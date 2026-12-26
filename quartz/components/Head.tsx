import { i18n } from "../i18n"
import { FullSlug, getFileExtension, joinSegments, pathToRoot } from "../util/path"
import { CSSResourceToStyleElement, JSResourceToScriptElement } from "../util/resources"
import { googleFontHref, googleFontSubsetHref } from "../util/theme"
import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "./types"
import { unescapeHTML } from "../util/escape"
export default (() => {
  const Head: QuartzComponent = ({
    cfg,
    fileData,
    externalResources,
    ctx,
  }: QuartzComponentProps) => {
    const titleSuffix = cfg.pageTitleSuffix ?? ""
    const title =
      (fileData.frontmatter?.title ?? i18n(cfg.locale).propertyDefaults.title) + titleSuffix
    const description =
      fileData.frontmatter?.socialDescription ??
      fileData.frontmatter?.description ??
      unescapeHTML(fileData.description?.trim() ?? i18n(cfg.locale).propertyDefaults.description)

    const { css, js, additionalHead } = externalResources

    const url = new URL(`https://${cfg.baseUrl ?? "example.com"}`)
    const path = url.pathname as FullSlug
    const baseDir = fileData.slug === "404" ? path : pathToRoot(fileData.slug!)
    const iconPath = joinSegments(baseDir, "static/icon.png")

    // Url of current page
    const socialUrl =
      fileData.slug === "404" ? url.toString() : joinSegments(url.toString(), fileData.slug!)


    // Canonical URL and structured data (JSON-LD) for search engines.
    // Only real page data is used; no author or dates are invented.
    const slug = fileData.slug ?? ""
    const canonicalPath =
      slug === "index" ? "" : slug.endsWith("/index") ? slug.slice(0, -"index".length) : slug
    const canonicalUrl =
      cfg.baseUrl && slug !== "404"
        ? encodeURI(joinSegments(url.toString(), canonicalPath) + (canonicalPath === "" ? "/" : ""))
        : null
    const siteUrl = cfg.baseUrl ? encodeURI(joinSegments(url.toString(), "") + "/") : null
    const pageTitle = fileData.frontmatter?.title ?? title
    const isCollectionPage = slug.endsWith("/index") || slug.startsWith("tags/")
    const modifiedDate = fileData.dates?.modified
    const structuredData =
      canonicalUrl === null
        ? null
        : slug === "index"
          ? {
              "@context": "https://schema.org",
              "@type": "WebSite",
              name: cfg.pageTitle,
              url: canonicalUrl,
              description,
              inLanguage: "ja-JP",
            }
          : {
              "@context": "https://schema.org",
              "@type": isCollectionPage ? "CollectionPage" : "Article",
              ...(isCollectionPage ? { name: pageTitle } : { headline: pageTitle }),
              description,
              url: canonicalUrl,
              mainEntityOfPage: canonicalUrl,
              isPartOf: { "@type": "WebSite", name: cfg.pageTitle, url: siteUrl },
              inLanguage: "ja-JP",
              ...(modifiedDate instanceof Date && !isNaN(modifiedDate.getTime())
                ? { dateModified: modifiedDate.toISOString() }
                : {}),
            }

    const usesCustomOgImage = false
    const ogImageDefaultPath = `https://${cfg.baseUrl}/static/og-image.png`

    return (
      <head>
        <title>{title}</title>
        <meta charSet="utf-8" />
        {cfg.theme.cdnCaching && cfg.theme.fontOrigin === "googleFonts" && (
          <>
            <link rel="preconnect" href="https://fonts.googleapis.com" />
            <link rel="preconnect" href="https://fonts.gstatic.com" />
            <link rel="stylesheet" href={googleFontHref(cfg.theme)} />
            {cfg.theme.typography.title && (
              <link rel="stylesheet" href={googleFontSubsetHref(cfg.theme, cfg.pageTitle)} />
            )}
          </>
        )}
        <link rel="preconnect" href="https://cdnjs.cloudflare.com" crossOrigin="anonymous" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />

        <meta name="og:site_name" content={cfg.pageTitle}></meta>
        <meta property="og:locale" content="ja_JP" />
        <meta property="og:title" content={title} />
        <meta property="og:type" content="website" />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content={title} />
        <meta name="twitter:description" content={description} />
        <meta property="og:description" content={description} />
        <meta property="og:image:alt" content={description} />

        {!usesCustomOgImage && (
          <>
            <meta property="og:image" content={ogImageDefaultPath} />
            <meta property="og:image:url" content={ogImageDefaultPath} />
            <meta name="twitter:image" content={ogImageDefaultPath} />
            <meta
              property="og:image:type"
              content={`image/${getFileExtension(ogImageDefaultPath) ?? "png"}`}
            />
          </>
        )}

        {cfg.baseUrl && (
          <>
            <meta property="twitter:domain" content={cfg.baseUrl}></meta>
            <meta property="og:url" content={socialUrl}></meta>
            <meta property="twitter:url" content={socialUrl}></meta>
          </>
        )}

        <link rel="icon" href={iconPath} />
        <meta name="description" content={description} />
        <meta name="generator" content="Quartz" />
        {(fileData.slug ?? "").startsWith("資料/") && (
          <meta name="robots" content="noindex, follow" />
        )}
        {canonicalUrl && <link rel="canonical" href={canonicalUrl} />}
        {structuredData && (
          <script
            type="application/ld+json"
            dangerouslySetInnerHTML={{
              __html: JSON.stringify(structuredData).replace(/</g, "\\u003c"),
            }}
          />
        )}


        {css.map((resource) => CSSResourceToStyleElement(resource, true))}
        {js
          .filter((resource) => resource.loadTime === "beforeDOMReady")
          .map((res) => JSResourceToScriptElement(res, true))}
        {additionalHead.map((resource) => {
          if (typeof resource === "function") {
            return resource(fileData)
          } else {
            return resource
          }
        })}
      </head>
    )
  }

  return Head
}) satisfies QuartzComponentConstructor
