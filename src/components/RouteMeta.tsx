import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { useLanguage } from "@/contexts/LanguageContext";
import routeMeta from "@/routeMeta.json";

const setMeta = (selector: string, attr: "content" | "href", value: string) => {
  document.querySelector(selector)?.setAttribute(attr, value);
};

/**
 * Keeps the tab title, description, canonical URL and share tags in step with
 * the current page and language. The same values are baked into each page's
 * static HTML at build time (scripts/prerender-routes.mjs) for crawlers.
 */
const RouteMeta = () => {
  const { pathname } = useLocation();
  const { language, t } = useLanguage();

  useEffect(() => {
    const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : "/";
    const route = routeMeta.routes.find((r) => r.path === path);
    const lang = language === "no" ? "no" : "en";
    const title = route ? route[lang].title : `${t("notFound.message")} | Maritime Automation`;
    document.title = title;
    if (!route) return;
    const url = routeMeta.site + (route.path === "/" ? "/" : route.path);
    const description = route[lang].description;
    const shareTitle = (route[lang] as { ogTitle?: string }).ogTitle ?? title;
    setMeta('meta[name="description"]', "content", description);
    setMeta('link[rel="canonical"]', "href", url);
    setMeta('meta[property="og:url"]', "content", url);
    setMeta('meta[property="og:title"]', "content", shareTitle);
    setMeta('meta[property="og:description"]', "content", description);
    setMeta('meta[name="twitter:title"]', "content", shareTitle);
    setMeta('meta[name="twitter:description"]', "content", description);
  }, [pathname, language, t]);

  return null;
};

export default RouteMeta;
