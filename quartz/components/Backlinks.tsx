import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "./types"
import style from "./styles/backlinks.scss"
import { resolveRelative, simplifySlug } from "../util/path"
import { i18n } from "../i18n"
import { classNames } from "../util/lang"
import OverflowListFactory from "./OverflowList"

interface BacklinksOptions {
  hideWhenEmpty: boolean
}

const defaultOptions: BacklinksOptions = {
  hideWhenEmpty: true,
}

export default ((opts?: Partial<BacklinksOptions>) => {
  const options: BacklinksOptions = { ...defaultOptions, ...opts }
  const { OverflowList, overflowListAfterDOMLoaded } = OverflowListFactory()

  const Backlinks: QuartzComponent = ({
    ctx,
    fileData,
    allFiles,
    displayClass,
    cfg,
  }: QuartzComponentProps) => {
    const slug = simplifySlug(fileData.slug!)
    // ページ毎の全件走査（O(N^2)）を避け、逆引きMapを1回だけ構築する。
    // allFiles配列の同一性で無効化する。順序は現行filterと同じallFiles順。
    const cache = (ctx as any).__backlinksCache as
      | { source: unknown; map: Map<string, typeof allFiles> }
      | undefined
    let map: Map<string, typeof allFiles>
    if (cache && cache.source === allFiles) {
      map = cache.map
    } else {
      map = new Map()
      for (const file of allFiles) {
        for (const link of new Set(file.links ?? [])) {
          const list = map.get(link)
          if (list) list.push(file)
          else map.set(link, [file])
        }
      }
      ;(ctx as any).__backlinksCache = { source: allFiles, map }
    }
    const backlinkFiles = map.get(slug) ?? []
    if (options.hideWhenEmpty && backlinkFiles.length == 0) {
      return null
    }
    return (
      <div class={classNames(displayClass, "backlinks")}>
        <h3>{i18n(cfg.locale).components.backlinks.title}</h3>
        <OverflowList>
          {backlinkFiles.length > 0 ? (
            backlinkFiles.map((f) => (
              <li>
                <a href={resolveRelative(fileData.slug!, f.slug!)} class="internal">
                  {f.frontmatter?.title}
                </a>
              </li>
            ))
          ) : (
            <li>{i18n(cfg.locale).components.backlinks.noBacklinksFound}</li>
          )}
        </OverflowList>
      </div>
    )
  }

  Backlinks.css = style
  Backlinks.afterDOMLoaded = overflowListAfterDOMLoaded

  return Backlinks
}) satisfies QuartzComponentConstructor
