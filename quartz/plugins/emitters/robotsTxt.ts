import { QuartzEmitterPlugin } from "../types"
import { write } from "./helpers"
import { FullSlug } from "../../util/path"

// Serves robots.txt at the site root (effective on the custom domain).
// Source/evidence pages carry a noindex meta tag, so crawling stays allowed
// for search engines to see that directive.
export const RobotsTxt: QuartzEmitterPlugin = () => ({
  name: "RobotsTxt",
  async emit(ctx) {
    const baseUrl = ctx.cfg.configuration.baseUrl
    const sitemap = baseUrl ? `\nSitemap: https://${baseUrl}/sitemap.xml\n` : "\n"
    const path = await write({
      ctx,
      content: `User-agent: *\nAllow: /\n${sitemap}`,
      slug: "robots" as FullSlug,
      ext: ".txt",
    })
    return [path]
  },
  async *partialEmit() {},
})
