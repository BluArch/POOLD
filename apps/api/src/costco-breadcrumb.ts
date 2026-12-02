const costcoOrigin = "https://www.costco.ca";

export function costcoProductId(link: unknown) {
  if (typeof link !== "string") return null;
  const url = URL.parse(link);
  return url?.origin === costcoOrigin
    ? (/^\/p\/-\/[^/]+\/(\d+)\/?$/.exec(url.pathname)?.[1] ?? null)
    : null;
}

/** Read the deepest category in the product page's own navigation. */
export function costcoBreadcrumb(
  html: string,
  productUrl: string,
): string | null {
  const canonical = /<link\b[^>]*rel="canonical"[^>]*href="([^"]+)"/i.exec(
    html,
  )?.[1];
  const id = costcoProductId(productUrl);
  if (!id || costcoProductId(canonical) !== id) return null;
  const json =
    /<script\b[^>]*\bid="BreadcrumbListSchema"[^>]*>([^<]+)<\/script>/i.exec(
      html,
    )?.[1];
  if (!json) return null;
  const list = JSON.parse(json);
  if (
    list?.["@type"] !== "BreadcrumbList" ||
    !Array.isArray(list.itemListElement)
  )
    return null;
  const categories = list.itemListElement.filter(
    (entry: { item?: string } | null) => {
      const url = entry?.item && URL.parse(entry.item);
      return (
        url && url.origin === costcoOrigin && url.pathname.endsWith(".html")
      );
    },
  );
  const leaf = categories.at(-1)?.name;
  return categories.length >= 2 &&
    typeof leaf === "string" &&
    leaf.trim().length > 0 &&
    leaf.trim().length <= 160
    ? leaf.trim()
    : null;
}

export async function fetchCostcoSubcategory(url: string) {
  if (!costcoProductId(url)) return null;
  const response = await fetch(url, {
    headers: { "Accept-Language": "en-CA" },
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  if (response.status === 404 || response.status === 410) return null;
  if (!response.ok || !response.body)
    throw new Error(`Costco returned HTTP ${response.status}`);
  // The breadcrumb precedes the large product state and reviews in the HTML.
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let html = "";
  try {
    while (html.length < 2_000_000) {
      const { done, value } = await reader.read();
      if (done) break;
      html += value;
      const start = html.indexOf('id="BreadcrumbListSchema"');
      if (start >= 0 && html.indexOf("</script>", start) >= 0) break;
    }
    return costcoBreadcrumb(html, url);
  } finally {
    await reader.cancel();
  }
}
