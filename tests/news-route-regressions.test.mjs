import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";

function makeRateLimitDb() {
  let requestCount = 0;
  return {
    prepare(sql) {
      return {
        bind() {
          return {
            async first() {
              if (sql.startsWith("INSERT INTO jarvis_api_rate_limits")) {
                requestCount += 1;
                return { request_count: requestCount };
              }
              return null;
            },
            async run() {
              return { meta: { changes: 0 } };
            }
          };
        }
      };
    }
  };
}

function rssItem({ title, link = "https://news.example/story", source, pubDate, description } = {}) {
  return [
    "<item>",
    title === undefined ? "" : "<title>" + title + "</title>",
    link === undefined ? "" : "<link>" + link + "</link>",
    source === undefined ? "" : "<source>" + source + "</source>",
    pubDate === undefined ? "" : "<pubDate>" + pubDate + "</pubDate>",
    description === undefined ? "" : "<description>" + description + "</description>",
    "</item>"
  ].join("");
}

function rss(items) {
  return "<rss><channel>" + items.join("") + "</channel></rss>";
}

async function callNews(body, fetchImpl) {
  const originalFetch = globalThis.fetch;
  const originalRandom = Math.random;
  globalThis.fetch = fetchImpl;
  Math.random = () => 1;
  try {
    const request = new Request("https://jarvis-test.example/news", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Origin": "https://hrhemanth2006-oss.github.io",
        "CF-Connecting-IP": "203.0.113.19"
      },
      body: JSON.stringify(body)
    });
    const response = await worker.fetch(request, {
      GEMINI_API_KEY: "gemini-test-key",
      MEMORY_DB: makeRateLimitDb(),
      MEMORY_CURSOR_SECRET: "news-route-test-secret-with-at-least-32-bytes"
    });
    return { response, data: await response.json() };
  } finally {
    globalThis.fetch = originalFetch;
    Math.random = originalRandom;
  }
}

const story = rssItem({
  title: "Sample headline",
  link: "https://news.example/sample",
  source: "Example News",
  pubDate: "Sat, 26 Dec 2026 01:00:00 GMT",
  description: "A short report."
});

test("01 uses Google News RSS first for a valid English topic", async () => {
  let requestedUrl = "";
  const { response, data } = await callNews({ query: "space exploration" }, async (url) => {
    requestedUrl = String(url);
    return new Response(rss([story]), { status: 200 });
  });
  assert.equal(response.status, 200, "Unexpected /news response: " + JSON.stringify(data));
  assert.match(requestedUrl, /^https:\/\/news\.google\.com\/rss\/search\?/);
  assert.equal(data.provider, "Google News RSS");
  assert.equal(data.news, true);
});

test("02 selects Kannada locale parameters for Kannada topics", async () => {
  let requestedUrl = "";
  const { response } = await callNews({ query: "ಕರ್ನಾಟಕ ಸುದ್ದಿ" }, async (url) => {
    requestedUrl = String(url);
    return new Response(rss([story]), { status: 200 });
  });
  assert.equal(response.status, 200);
  assert.match(requestedUrl, /hl=kn-IN/);
  assert.match(requestedUrl, /ceid=IN%3Akn|ceid=IN:kn/);
});

test("03 accepts topic when query is absent", async () => {
  let requestedUrl = "";
  const { response } = await callNews({ topic: "science" }, async (url) => {
    requestedUrl = String(url);
    return new Response(rss([story]), { status: 200 });
  });
  assert.equal(response.status, 200);
  assert.match(new URL(requestedUrl).searchParams.get("q"), /^science/);
});

test("04 gives query precedence over topic", async () => {
  let requestedUrl = "";
  const { response } = await callNews({ query: "astronomy", topic: "politics" }, async (url) => {
    requestedUrl = String(url);
    return new Response(rss([story]), { status: 200 });
  });
  assert.equal(response.status, 200);
  assert.match(new URL(requestedUrl).searchParams.get("q"), /^astronomy/);
  assert.doesNotMatch(new URL(requestedUrl).searchParams.get("q"), /politics/);
});

test("05 caps the supplied topic at 300 characters before feed construction", async () => {
  const topic = "x".repeat(350);
  let requestedUrl = "";
  const { response } = await callNews({ query: topic }, async (url) => {
    requestedUrl = String(url);
    return new Response(rss([story]), { status: 200 });
  });
  assert.equal(response.status, 200);
  const feedQuery = new URL(requestedUrl).searchParams.get("q");
  assert.equal(feedQuery.slice(0, 300), "x".repeat(300));
  assert.equal(feedQuery.length, 309);
});

test("06 uses the India and Karnataka default feed when no topic is supplied", async () => {
  let requestedUrl = "";
  const { response } = await callNews({}, async (url) => {
    requestedUrl = String(url);
    return new Response(rss([story]), { status: 200 });
  });
  assert.equal(response.status, 200);
  assert.match(new URL(requestedUrl).searchParams.get("q"), /India Karnataka latest news/);
});

test("07 falls back to Bing RSS when Google returns an HTTP error", async () => {
  const urls = [];
  const { response, data } = await callNews({ query: "technology" }, async (url) => {
    urls.push(String(url));
    if (urls.length === 1) return new Response("unavailable", { status: 503 });
    return new Response(rss([story]), { status: 200 });
  });
  assert.equal(response.status, 200);
  assert.equal(urls.length, 2);
  assert.match(urls[1], /^https:\/\/www\.bing\.com\/news\/search\?/);
  assert.equal(data.provider, "Bing News RSS");
});

test("08 falls back to Bing when Google returns an empty RSS feed", async () => {
  const urls = [];
  const { response, data } = await callNews({ query: "technology" }, async (url) => {
    urls.push(String(url));
    return new Response(urls.length === 1 ? "<rss><channel></channel></rss>" : rss([story]), { status: 200 });
  });
  assert.equal(response.status, 200);
  assert.equal(urls.length, 2);
  assert.equal(data.provider, "Bing News RSS");
});

test("09 falls back to Bing after a Google network error", async () => {
  const urls = [];
  const { response, data } = await callNews({ query: "technology" }, async (url) => {
    urls.push(String(url));
    if (urls.length === 1) throw new TypeError("simulated connection reset");
    return new Response(rss([story]), { status: 200 });
  });
  assert.equal(response.status, 200);
  assert.equal(urls.length, 2);
  assert.equal(data.provider, "Bing News RSS");
});

test("10 returns 503 when both RSS providers return no usable items", async () => {
  let calls = 0;
  const { response, data } = await callNews({ query: "technology" }, async () => {
    calls += 1;
    return new Response("<rss><channel></channel></rss>", { status: 200 });
  });
  assert.equal(response.status, 503);
  assert.equal(calls, 2);
  assert.match(data.error, /No recent matching news found/);
});

test("11 ignores RSS items without a title", async () => {
  const feed = rss([
    rssItem({ title: undefined, link: "https://news.example/no-title" }),
    rssItem({ title: "Kept headline", link: "https://news.example/kept" })
  ]);
  const { response, data } = await callNews({ query: "technology" }, async () => new Response(feed, { status: 200 }));
  assert.equal(response.status, 200);
  assert.equal(data.sources.length, 1);
  assert.equal(data.sources[0].title, "Kept headline");
});

test("12 ignores RSS items without a link", async () => {
  const feed = rss([
    rssItem({ title: "No link headline", link: "" }),
    rssItem({ title: "Kept headline", link: "https://news.example/kept" })
  ]);
  const { response, data } = await callNews({ query: "technology" }, async () => new Response(feed, { status: 200 }));
  assert.equal(response.status, 200);
  assert.equal(data.sources.length, 1);
  assert.equal(data.sources[0].url, "https://news.example/kept");
});

test("13 limits the response to five source entries when the feed contains eight", async () => {
  const items = Array.from({ length: 8 }, (_, index) => rssItem({
    title: "Headline " + (index + 1),
    link: "https://news.example/" + (index + 1)
  }));
  const { response, data } = await callNews({ query: "technology" }, async () => new Response(rss(items), { status: 200 }));
  assert.equal(response.status, 200);
  assert.equal(data.sources.length, 5);
  assert.equal(data.sources[4].title, "Headline 5");
});

test("14 decodes XML entities in titles and source names", async () => {
  const feed = rss([rssItem({
    title: "AI &amp; India &lt;Update&gt;",
    source: "News &amp; Media",
    link: "https://news.example/entities"
  })]);
  const { response, data } = await callNews({ query: "technology" }, async () => new Response(feed, { status: 200 }));
  assert.equal(response.status, 200);
  assert.equal(data.sources[0].title, "AI & India <Update>");
  assert.equal(data.sources[0].source, "News & Media");
});

test("15 unwraps CDATA title values from RSS items", async () => {
  const feed = rss([rssItem({
    title: "<![CDATA[Kannada headline: ವಿಶೇಷ ವರದಿ]]>",
    link: "https://news.example/cdata"
  })]);
  const { response, data } = await callNews({ query: "technology" }, async () => new Response(feed, { status: 200 }));
  assert.equal(response.status, 200);
  assert.equal(data.sources[0].title, "Kannada headline: ವಿಶೇಷ ವರದಿ");
});

test("16 strips HTML markup and normalizes whitespace in RSS descriptions", async () => {
  const feed = rss([rssItem({
    title: "Formatted story",
    link: "https://news.example/html",
    description: "A <b>bold</b> update&nbsp;with <a href=\"https://example.com\">details</a>."
  })]);
  const { response, data } = await callNews({ query: "technology" }, async () => new Response(feed, { status: 200 }));
  assert.equal(response.status, 200);
  assert.match(data.reply, /A bold update with details/);
  assert.doesNotMatch(data.reply, /<b>|<a href=/);
});
