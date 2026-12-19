import {voisRoute} from "./vois-route.mjs";

const CHANNELS = [
  "newsmakerlive",
  "ro_newsmakerlive",
  "PointNews",
  "tv8md",
  "agoramd",
  "stirimd",
  "KpMoldova"
];

const HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Access-Control-Allow-Origin": "https://timmel6.github.io",
  "Access-Control-Allow-Methods": "GET, OPTIONS"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: HEADERS
  });
}

function normalize(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/ё/g, "е");
}

async function readChannel(channel) {
  const response = await fetch(
    `https://t.me/s/${channel}`
  );

  if (!response.ok) {
    throw new Error(`Telegram HTTP ${response.status}`);
  }

  const posts = [];
  let current;

  const parser = new HTMLRewriter()
    .on(".tgme_widget_message", {
      element(el) {
        current = {
          source: "Telegram",
          author: channel,
          text: "",
          url: "",
          publishedAt: ""
        };

        const id = el.getAttribute("data-post");

        if (id) {
          current.url = `https://t.me/${id}`;
        }

        posts.push(current);
      }
    })
    .on(".tgme_widget_message_text", {
      text(chunk) {
        if (current) current.text += chunk.text;
      }
    })
    .on("time[datetime]", {
      element(el) {
        if (current) {
          current.publishedAt =
            el.getAttribute("datetime");
        }
      }
    });

  await parser.transform(response).text();

  return posts.map(post => ({
    ...post,
    title: post.text.trim().slice(0, 150)
  }));
}

async function searchTelegram(query, period) {
  const words = normalize(query)
    .replace(/\bmoldova$/, "")
    .trim()
    .split(/\s+/)
    .filter(word => word.length > 1);


  const batches = await Promise.allSettled(
    CHANNELS.map(readChannel)
  );

  const successful = batches.filter(
    batch => batch.status === "fulfilled"
  );

  if (!successful.length) {
    throw new Error("Telegram sources unavailable");
  }

  return successful
    .flatMap(batch => batch.value)
    .filter(post => {
      const date = Date.parse(post.publishedAt);
      const text = normalize(post.text);

      return post.url &&
        post.text &&
        date >= period.from &&
        date < period.until &&
        words.every(word => text.includes(word));
    });
}

const DAY = 86400000;
function calendarDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return null;
  const t = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(t) && new Date(t).toISOString().slice(0,10) === value ? t : null;
}
function searchPeriod(params, now = Date.now()) {
  const mode = params.get("period") || "1";
  if (!["1", "3", "7", "30", "custom"].includes(mode)) return null;
  if (!params.has("period")) return { from: now - DAY, until: now + 1, tavily: {time_range:"day"} };
  const from=Date.parse(params.get("since") || ""), until=Date.parse(params.get("until") || "");
  const start=params.get("start_date"), end=params.get("end_date");
  const sd=calendarDate(start), ed=calendarDate(end);
  if (!Number.isFinite(from) || !Number.isFinite(until) || from >= until ||
      until > now + 300000 || sd === null || ed === null || sd > ed ||
      Math.abs(sd - from) > 2*DAY || Math.abs(ed - until) > 2*DAY) return null;
  const tavily=mode==="1" ? {time_range:"day"} : {start_date:start,end_date:end};
  return {from,until,tavily};
}
async function searchSocial(query, source, env, period) {
  if (!env.TAVILY_API_KEY) {
    throw new Error("TAVILY_API_KEY is missing");
  }

  const domain = source === "facebook"
    ? "facebook.com"
    : "tiktok.com";

  const response = await fetch(
    "https://api.tavily.com/search",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${env.TAVILY_API_KEY}`
      },
      body: JSON.stringify({
        query: `${query} Moldova Republica Moldova`,
        search_depth: "basic",
        topic: "general",
        ...period.tavily,
        include_published_date: true,
        max_results: 10,
        include_domains: [domain],
        include_answer: false,
        include_raw_content: false
      })
    }
  );

  if (!response.ok) {
    throw new Error(`Tavily HTTP ${response.status}`);
  }

  const data = await response.json();

  return (data.results || [])
    .filter(item => {
      try {
        const host = new URL(item.url).hostname;
        return host === domain ||
          host.endsWith("." + domain);
      } catch {
        return false;
      }
    })
    .map(item => ({
      source: source === "facebook"
        ? "Facebook"
        : "TikTok",
      title: item.title || "",
      text: item.content || "",
      url: item.url,
      publishedAt: "",
      estimatedDate: item.published_date || "",
      dateVerified: false,
      score: item.score || 0
    }));
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === "/brand-search") return voisRoute(request, env);
    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: HEADERS
      });
    }

    if (request.method !== "GET") {
      return json({ error: "Method not allowed" }, 405);
    }

    const url = new URL(request.url);

    if (url.pathname === "/") {
      return json({
        status: "online",
        service: "MediaRadar Moldova",
        version: "2.1",
        periods: true,
        modules: [
          "telegram",
          "facebook",
          "tiktok"
        ],
        channels: CHANNELS.length,
        tavilyConfigured: Boolean(env.TAVILY_API_KEY)
      });
    }

    if (url.pathname !== "/search") {
      return json({ error: "Not found" }, 404);
    }

    const query = (
      url.searchParams.get("q") || ""
    ).trim();

    const source = (
      url.searchParams.get("source") || "telegram"
    ).toLowerCase();

    if (!query || query.length > 300) {
      return json({ error: "Invalid query" }, 400);
    }

    const period = searchPeriod(url.searchParams);
    if (!period) return json({error:"Invalid search period"}, 400);

    try {
      let results = [];

      if (source === "telegram") {
        results = await searchTelegram(query, period);
      } else if (
        source === "facebook" ||
        source === "tiktok"
      ) {
        results = await searchSocial(
          query, source, env, period
        );
      } else {
        return json({
          error: "Unknown source"
        }, 400);
      }

      const unique = [
        ...new Map(
          results.map(item => [item.url, item])
        ).values()
      ];

      unique.sort((a, b) =>
        (Date.parse(b.publishedAt) || 0) -
        (Date.parse(a.publishedAt) || 0)
      );

      return json(unique);

    } catch (error) {
      return json({
        error: error.message,
        source
      }, 502);
    }
  }
};

