import crypto from "crypto"
import fs from "fs"
import path from "path"
import zlib from "zlib"
import { VFile } from "vfile"
import { Root as HTMLRoot } from "hast"
import { ProcessedContent } from "../plugins/vfile"
import { BuildCtx } from "./ctx"
import { FilePath, FullSlug, slugifyFilePath, transformLink, TransformOptions } from "./path"
import { createDateComputer, Options as DateOptions } from "../plugins/transformers/lastmod"

// コンテンツハッシュによるparseキャッシュ（2026-12-19）。
//
// parse段階の全ファイル横断依存はCrawlLinksのshortestリンク解決
// （ctx.allSlugs集合）ただ1点である（検証記録:
// ~/workspace/quartz-hash-cache-2026-12-19/analysis/）。
// そこで「全変換後hast＋VFile.data」をファイル単位でキャッシュし、
//   - キー = hash(コード/設定フィンガープリント + slug + 原文バイト列)
//   - 日付（dates）は外部状態（git/filesystem）に依存するため保存せず、
//     ヒット時に毎回再計算する
//   - リンクは保存時に「変換前dest＋解決後href」を記録し（links.ts）、
//     ヒット時に現行allSlugsで再計算して全件一致を検証する。
//     不一致（同名ファイル追加でshortest解決が反転した場合等）の
//     ファイルだけ再parseにフォールバックする
// という設計で、変更分だけ再変換する。
// allSlugs自体をキーに含めるとファイル1件追加で全件無効化されるため含めない。
//
// 有効化は `--parse-cache <dir>` 指定時のみ。concurrency=1経路のみ対応
// （CIはconcurrency=1）。worker経路では無効のまま従来どおり処理する。

const CACHE_VERSION = 1

interface LinkMetaEntry {
  raw: string
  resolved: string
}

export interface CacheLinkMeta {
  strategy: TransformOptions["strategy"]
  entries: LinkMetaEntry[]
}

interface CacheEntry {
  v: number
  slug: string
  relativePath: string
  tree: HTMLRoot
  // dates / htmlAst / blocks / filePath / relativePath / slug を除いたVFile.data
  data: Record<string, unknown>
  hasHtmlAst: boolean
  blockIds: string[] | null
  linkMeta: CacheLinkMeta | null
}

export interface ParseCacheStats {
  hits: number
  misses: number
  invalid: number
  saved: number
}

// --- コード/設定フィンガープリント -------------------------------------
// transformer・parse処理・リンク解決・設定・依存バージョンが変われば
// 全エントリを無効化する（頻度が低いため全無効化でよい）。
let fingerprintCache: string | undefined
function codeFingerprint(): string {
  if (fingerprintCache) return fingerprintCache
  const hash = crypto.createHash("sha256")
  const root = process.cwd()
  const files: string[] = [
    "quartz.config.ts",
    "package-lock.json",
    "quartz/processors/parse.ts",
    "quartz/util/path.ts",
    "quartz/util/parseCache.ts",
  ]
  try {
    const transformerDir = path.join(root, "quartz/plugins/transformers")
    for (const name of fs.readdirSync(transformerDir).sort()) {
      if (name.endsWith(".ts")) files.push(`quartz/plugins/transformers/${name}`)
    }
  } catch {
    // ディレクトリが読めない場合は固定リストのみで判定する
  }
  for (const rel of files) {
    hash.update(rel)
    hash.update("\0")
    try {
      hash.update(fs.readFileSync(path.join(root, rel)))
    } catch {
      hash.update("<missing>")
    }
    hash.update("\0")
  }
  fingerprintCache = hash.digest("hex")
  return fingerprintCache
}

function cacheKey(slug: string, raw: Buffer): string {
  const hash = crypto.createHash("sha256")
  hash.update(codeFingerprint())
  hash.update("\0")
  hash.update(slug)
  hash.update("\0")
  hash.update(raw)
  return hash.digest("hex")
}

// --- 直列化 -------------------------------------------------------------
// DateはJSON化で文字列になるためタグ付きで往復させる。
// hastノードのpositionはemit側で使われておらず容量の約1/4を占めるため落とす
// （frontmatter等の通常オブジェクトの"position"キーは落とさない）。
function serialize(entry: CacheEntry): Buffer {
  const json = JSON.stringify(entry, function (this: any, key: string, value: any) {
    if (key === "position" && this && typeof this.type === "string") {
      return undefined
    }
    const original = this ? this[key] : value
    if (original instanceof Date) {
      return { __quartzCacheDate: original.toISOString() }
    }
    return value
  })
  return zlib.gzipSync(json, { level: 6 })
}

function deserialize(buf: Buffer): CacheEntry {
  const json = zlib.gunzipSync(buf).toString("utf-8")
  return JSON.parse(json, (_key, value) => {
    if (
      value &&
      typeof value === "object" &&
      Object.keys(value).length === 1 &&
      typeof value.__quartzCacheDate === "string"
    ) {
      return new Date(value.__quartzCacheDate)
    }
    return value
  }) as CacheEntry
}

// --- キャッシュ本体 -----------------------------------------------------
export class ParseCache {
  readonly stats: ParseCacheStats = {
    hits: 0,
    misses: 0,
    invalid: 0,
    saved: 0,
  }
  private dir: string
  private ctx: BuildCtx
  private computeDates: ((file: VFile) => Promise<void>) | undefined
  private dirReady: Promise<void> | undefined

  constructor(ctx: BuildCtx, dir: string) {
    this.ctx = ctx
    this.dir = dir
    // CreatedModifiedDateプラグインが有効な場合のみ、同じpriorityで日付を再計算する
    const datePlugin = ctx.cfg.plugins.transformers.find(
      (p) => p.name === "CreatedModifiedDate",
    ) as { createdModifiedDatePriority?: DateOptions["priority"] } | undefined
    if (datePlugin) {
      this.computeDates = createDateComputer(ctx, {
        priority: datePlugin.createdModifiedDatePriority,
      })
    }
  }

  private entryPath(key: string): string {
    // 1ディレクトリに数千ファイルが並ぶのを避けて先頭2文字で分割する
    return path.join(this.dir, key.slice(0, 2), `${key}.json.gz`)
  }

  private slugFor(fp: FilePath): { relativePath: FilePath; slug: FullSlug } {
    const relativePath = path.posix.relative(this.ctx.argv.directory, fp) as FilePath
    return { relativePath, slug: slugifyFilePath(relativePath) }
  }

  /**
   * キャッシュヒット時は復元したProcessedContentを、ミス/無効時はnullを返す。
   * rawは原文バイト列（呼び出し側で読んだもの）。
   */
  async load(fp: FilePath, raw: Buffer): Promise<ProcessedContent | null> {
    const { relativePath, slug } = this.slugFor(fp)
    const key = cacheKey(slug, raw)
    let entry: CacheEntry
    try {
      entry = deserialize(await fs.promises.readFile(this.entryPath(key)))
    } catch {
      this.stats.misses++
      return null
    }

    const invalid = (reason: string): null => {
      this.stats.invalid++
      if (this.ctx.argv.verbose) {
        console.log(`[parse-cache] invalid (${reason}): ${fp}`)
      }
      return null
    }

    if (entry.v !== CACHE_VERSION || entry.slug !== slug || entry.relativePath !== relativePath) {
      return invalid("version/slug mismatch")
    }

    // リンク解決の検証: 現行allSlugsで再計算し、保存時の解決結果と全件一致するか
    if (entry.linkMeta) {
      for (const { raw: dest, resolved } of entry.linkMeta.entries) {
        const now = transformLink(slug, dest, {
          strategy: entry.linkMeta.strategy,
          allSlugs: this.ctx.allSlugs,
        })
        if (now !== resolved) {
          return invalid(`link resolution changed: ${dest}`)
        }
      }
    }

    const file = new VFile({ path: fp, value: "" })
    file.data = { ...entry.data } as VFile["data"]
    file.data.filePath = fp
    file.data.relativePath = relativePath
    file.data.slug = slug

    const tree = entry.tree
    if (entry.hasHtmlAst) {
      file.data.htmlAst = tree
    }
    if (entry.blockIds !== null) {
      const blocks: Record<string, any> = {}
      const wanted = new Set(entry.blockIds)
      const walk = (node: any): void => {
        if (wanted.size === 0) return
        if (node.type === "element" && typeof node.properties?.id === "string") {
          if (wanted.has(node.properties.id) && !(node.properties.id in blocks)) {
            blocks[node.properties.id] = node
            wanted.delete(node.properties.id)
          }
        }
        for (const child of node.children ?? []) walk(child)
      }
      walk(tree)
      if (wanted.size > 0) {
        return invalid(`block reference not found: ${[...wanted].join(",")}`)
      }
      file.data.blocks = blocks
    }

    // 日付は外部状態に依存するため保存せず毎回再計算する
    if (this.computeDates) {
      await this.computeDates(file)
    }

    this.stats.hits++
    if (this.ctx.argv.verbose) {
      console.log(`[parse-cache] hit: ${fp} -> ${slug}`)
    }
    return [tree, file]
  }

  /** parse済みコンテンツをキャッシュへ保存する。失敗してもビルドは止めない。 */
  async save(fp: FilePath, raw: Buffer, content: ProcessedContent): Promise<void> {
    try {
      const [tree, file] = content
      const { relativePath, slug } = this.slugFor(fp)
      const {
        htmlAst,
        blocks,
        dates,
        filePath,
        relativePath: _rp,
        slug: _s,
        ...rest
      } = file.data as Record<string, any>
      const linkMeta = (rest as any).__cacheLinkMeta as CacheLinkMeta | undefined
      delete (rest as any).__cacheLinkMeta
      // emit側へ一時メタデータを渡さない
      delete (file.data as Record<string, any>).__cacheLinkMeta

      const entry: CacheEntry = {
        v: CACHE_VERSION,
        slug,
        relativePath,
        tree,
        data: rest,
        hasHtmlAst: htmlAst !== undefined,
        blockIds: blocks ? Object.keys(blocks) : null,
        linkMeta: linkMeta ?? null,
      }

      const dest = this.entryPath(cacheKey(slug, raw))
      this.dirReady ??= fs.promises.mkdir(this.dir, { recursive: true }).then(() => undefined)
      await this.dirReady
      await fs.promises.mkdir(path.dirname(dest), { recursive: true })
      const tmp = `${dest}.tmp-${process.pid}`
      await fs.promises.writeFile(tmp, serialize(entry))
      await fs.promises.rename(tmp, dest)
      this.stats.saved++
    } catch (err) {
      if (this.ctx.argv.verbose) {
        console.log(`[parse-cache] save failed: ${fp}: ${err}`)
      }
    }
  }
}
