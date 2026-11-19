/**
 * The policy documents (Terms, Privacy, Refund, Certification, Delete account), from legal/<lang>/<doc>.md:
 *   GET /legal                  index page (public; the Play Store "delete account" link points at /legal/delete-account)
 *   GET /legal/:doc?lang=hi     the document as a web page (English, or the Hindi summary)
 *   GET /api/v1/legal           the list, with titles and addresses (for the app)
 *   GET /api/v1/legal/:doc      the Markdown, for the app to render with its own components
 * The files use the small Markdown dialect of shared/markdown.ts; the page is built from its parsed
 * blocks with every piece of text escaped, so a document cannot inject markup.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Router, type Request } from "express";
import { LEGAL_DOCS, LEGAL_DOC_TITLES, isLegalDoc, type LegalDoc } from "@shared/constants";
import { parseMarkdown, type Block, type Inline } from "@shared/markdown";
import { notFound } from "../errors";
import { LEGAL_VERSION, LEGAL_VERSION_TEXT } from "../legalVersion";
import { logger } from "../logger";
import type { Limiters } from "../middleware/rateLimit";
import { LEGAL_DIR } from "../paths";
import { getOrganisation, policyUrls } from "../services/settings";
import { originOf } from "../utils/origin";
import { paramStr } from "../utils/params";

type DocLang = "en" | "hi";

const files = new Map<string, string | null>();

/** The document's text (read once). The Hindi summary falls back to English when it is missing. */
export function readLegalDoc(doc: LegalDoc, lang: DocLang): { lang: DocLang; markdown: string } | null {
  for (const l of lang === "hi" ? (["hi", "en"] as const) : (["en"] as const)) {
    const key = `${l}/${doc}`;
    if (!files.has(key)) {
      try {
        files.set(key, readFileSync(join(LEGAL_DIR, l, `${doc}.md`), "utf8"));
      } catch (error) {
        logger.error({ err: error, file: `legal/${key}.md` }, "policy document missing");
        files.set(key, null);
      }
    }
    const markdown = files.get(key);
    if (markdown) return { lang: l, markdown };
  }
  return null;
}

const langOf = (req: Request): DocLang => (String(req.query.lang ?? "").toLowerCase().startsWith("hi") ? "hi" : "en");

function docParam(req: Request): LegalDoc {
  const doc = paramStr(req.params.doc).toLowerCase();
  if (!isLegalDoc(doc)) throw notFound("Document");
  return doc;
}

// ─── HTML ───────────────────────────────────────────────────────────────────
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

function inlineHtml(nodes: Inline[]): string {
  return nodes
    .map((n) => {
      switch (n.type) {
        case "text":
          return esc(n.text);
        case "code":
          return `<code>${esc(n.text)}</code>`;
        case "bold":
          return `<strong>${inlineHtml(n.children)}</strong>`;
        case "italic":
          return `<em>${inlineHtml(n.children)}</em>`;
        case "link": {
          const external = /^https?:/i.test(n.href);
          return `<a href="${esc(n.href)}"${external ? ' rel="noopener noreferrer"' : ""}>${inlineHtml(n.children)}</a>`;
        }
      }
    })
    .join("");
}

export function blocksHtml(blocks: Block[]): string {
  return blocks
    .map((b) => {
      switch (b.type) {
        case "heading":
          return `<h${b.level}>${inlineHtml(b.children)}</h${b.level}>`;
        case "paragraph":
          return `<p>${inlineHtml(b.children)}</p>`;
        case "list": {
          const tag = b.ordered ? "ol" : "ul";
          return `<${tag}>${b.items.map((item) => `<li>${inlineHtml(item)}</li>`).join("")}</${tag}>`;
        }
        case "quote":
          return `<blockquote>${inlineHtml(b.children)}</blockquote>`;
        case "rule":
          return "<hr>";
      }
    })
    .join("\n");
}

const STYLE = `
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans","Noto Sans Devanagari",sans-serif;background:#FFFDF7;color:#2C2C2C;line-height:1.6}
main{max-width:760px;margin:0 auto;padding:28px 20px 48px}
.brand{color:#FF6B2C;font-weight:700;letter-spacing:.06em;font-size:13px;text-transform:uppercase}
nav{display:flex;flex-wrap:wrap;gap:8px 14px;margin:14px 0 6px;font-size:14px}
nav a{color:#5b4a3a}nav a[aria-current]{font-weight:700;color:#2C2C2C;text-decoration:none}
.lang{font-size:14px;margin-bottom:8px}
article{margin-top:12px;padding:24px;border:1px solid #E8E2D4;border-radius:14px;background:#fff;overflow-wrap:anywhere}
h1{font-size:26px;line-height:1.25;margin:0 0 8px}h2{font-size:20px;margin:28px 0 8px}h3{font-size:17px;margin:20px 0 6px}
blockquote{margin:16px 0;padding:10px 16px;border-left:4px solid #FF6B2C;background:#FFF4EC}
hr{border:0;border-top:1px solid #E8E2D4;margin:28px 0}
a{color:#B34A16}
footer{color:#777;font-size:13px;margin-top:18px}
@media (prefers-color-scheme:dark){body{background:#17140f;color:#eee6da}article{background:#211c15;border-color:#3b3328}nav a{color:#d8c6b4}nav a[aria-current]{color:#fff}blockquote{background:#2b2118}a{color:#ff9a66}}
`;

function htmlPage(opts: { title: string; lang: DocLang; brand: string; nav: string; body: string; footer: string }): string {
  return `<!doctype html>
<html lang="${opts.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(opts.title)} · ${esc(opts.brand)}</title>
<style>${STYLE}</style></head><body><main>
<div class="brand">${esc(opts.brand)}</div>
${opts.nav}
<article>${opts.body}</article>
<footer>${opts.footer}</footer>
</main></body></html>`;
}

function navHtml(current: LegalDoc | null, lang: DocLang): string {
  const q = lang === "hi" ? "?lang=hi" : "";
  const links = LEGAL_DOCS.map(
    (d) => `<a href="/legal/${d}${q}"${d === current ? ' aria-current="page"' : ""}>${esc(LEGAL_DOC_TITLES[d][lang])}</a>`
  ).join("");
  return `<nav aria-label="Policies">${links}</nav>`;
}

function setPageHeaders(res: import("express").Response): void {
  res.set({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "public, max-age=300",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  });
}

/** GET /legal and /legal/:doc */
export function legalPageRoutes(l: Limiters): Router {
  const r = Router();

  r.get("/", l.anonymous, async (req, res) => {
    const lang = langOf(req);
    const org = await getOrganisation();
    const q = lang === "hi" ? "?lang=hi" : "";
    const list = LEGAL_DOCS.map((d) => `<li><a href="/legal/${d}${q}">${esc(LEGAL_DOC_TITLES[d][lang])}</a></li>`).join("");
    setPageHeaders(res);
    res.send(
      htmlPage({
        title: lang === "hi" ? "नीतियाँ" : "Policies",
        lang,
        brand: org.brandName,
        nav: `<div class="lang">${lang === "hi" ? '<a href="/legal">English</a>' : '<a href="/legal?lang=hi">हिंदी</a>'}</div>`,
        body: `<h1>${lang === "hi" ? "नीतियाँ" : "Policies"}</h1><ul>${list}</ul>`,
        footer: `${esc(org.legalName)}${org.cin ? ` · CIN ${esc(org.cin)}` : ""}`,
      })
    );
  });

  r.get("/:doc", l.anonymous, async (req, res) => {
    const doc = docParam(req);
    const wanted = langOf(req);
    const found = readLegalDoc(doc, wanted);
    if (!found) throw notFound("Document");
    const org = await getOrganisation();
    const other = found.lang === "hi" ? `<a href="/legal/${doc}">Read in English</a>` : `<a href="/legal/${doc}?lang=hi">हिंदी में पढ़ें</a>`;
    setPageHeaders(res);
    res.send(
      htmlPage({
        title: LEGAL_DOC_TITLES[doc][found.lang],
        lang: found.lang,
        brand: org.brandName,
        nav: navHtml(doc, found.lang) + `<div class="lang">${other}</div>`,
        body: blocksHtml(parseMarkdown(found.markdown)),
        footer: `${found.lang === "hi" ? "संस्करण" : "Version"} ${esc(LEGAL_VERSION_TEXT)}`,
      })
    );
  });

  return r;
}

/** GET /api/v1/legal and /api/v1/legal/:doc */
export function legalApiRoutes(l: Limiters): Router {
  const r = Router();

  r.get("/", l.anonymous, async (req, res) => {
    const urls = policyUrls(await getOrganisation(), originOf(req));
    res.json({
      version: LEGAL_VERSION,
      versionText: LEGAL_VERSION_TEXT,
      documents: LEGAL_DOCS.map((doc) => ({ doc, title: LEGAL_DOC_TITLES[doc], url: urls[doc] })),
    });
  });

  r.get("/:doc", l.anonymous, async (req, res) => {
    const doc = docParam(req);
    const found = readLegalDoc(doc, langOf(req));
    if (!found) throw notFound("Document");
    const urls = policyUrls(await getOrganisation(), originOf(req));
    res.json({
      doc,
      lang: found.lang,
      title: LEGAL_DOC_TITLES[doc][found.lang],
      version: LEGAL_VERSION,
      versionText: LEGAL_VERSION_TEXT,
      url: urls[doc],
      markdown: found.markdown,
    });
  });

  return r;
}
