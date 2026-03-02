const express = require('express');
const cors = require('cors');
const RSSParser = require('rss-parser');
const cron = require('node-cron');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());

const parser = new RSSParser({
  timeout: 8000,
  headers: { 'User-Agent': 'ArtPulse/1.0 (RSS Reader)' },
  customFields: { item: ['media:content', 'media:thumbnail', 'enclosure'] }
});

// Load feed list
const feeds = JSON.parse(fs.readFileSync(path.join(__dirname, 'feeds.json'), 'utf8'));

// In-memory cache
let cache = {
  news: [],       // All art news (mixed)
  market: [],     // Market / auction / collector intel
  museum: [],     // Museum feeds
  visionary: [],  // New Contemporary / Visionary
  lastUpdated: null
};

// Category → cache bucket mapping
const BUCKET_MAP = {
  'Art News & Criticism': 'news',
  'Art Fairs': 'news',
  'Market / Collector Intel': 'market',
  'Museum': 'museum',
  'Visionary / New Contemporary / Pop Surrealism': 'visionary',
  'Social / Emerging': 'news',
  'Academic / Theory': 'news',
  'Nature / Wildlife / Eco Art': 'news',
  'Indigenous Art': 'news',
  'Regional – Pacific Northwest': 'news',
  'Regional – Southwest': 'news',
  'Regional – Canada': 'news',
};

function timeAgo(date) {
  const now = Date.now();
  const diff = now - new Date(date).getTime();
  const mins = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  if (hours < 24) return `${hours}h ago`;
  return `${days}d ago`;
}

function cleanText(str) {
  if (!str) return '';
  return str
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchFeed(feed) {
  try {
    const result = await parser.parseURL(feed.rss);
    return (result.items || []).slice(0, 5).map(item => ({
      source: feed.name,
      sourceUrl: feed.url,
      category: feed.category,
      title: cleanText(item.title || ''),
      summary: cleanText(item.contentSnippet || item.summary || item.content || '').slice(0, 180),
      url: item.link || item.guid || feed.url,
      pubDate: item.pubDate || item.isoDate || null,
      timeAgo: timeAgo(item.pubDate || item.isoDate || Date.now()),
    }));
  } catch (e) {
    // Silently skip failed feeds
    return [];
  }
}

async function refreshAllFeeds() {
  console.log(`[${new Date().toISOString()}] Refreshing feeds...`);

  // Reset buckets
  const fresh = { news: [], market: [], museum: [], visionary: [], lastUpdated: new Date().toISOString() };

  // Fetch all feeds in parallel (batched to avoid overwhelming)
  const BATCH = 10;
  for (let i = 0; i < feeds.length; i += BATCH) {
    const batch = feeds.slice(i, i + BATCH);
    const results = await Promise.all(batch.map(f => fetchFeed(f)));
    results.forEach((items, idx) => {
      const bucket = BUCKET_MAP[batch[idx].category] || 'news';
      fresh[bucket].push(...items);
    });
  }

  // Sort each bucket by date, dedupe by URL
  for (const key of ['news', 'market', 'museum', 'visionary']) {
    const seen = new Set();
    fresh[key] = fresh[key]
      .filter(item => {
        if (!item.url || seen.has(item.url)) return false;
        seen.add(item.url);
        return true;
      })
      .sort((a, b) => new Date(b.pubDate || 0) - new Date(a.pubDate || 0));
  }

  cache = fresh;
  console.log(`[${new Date().toISOString()}] Done. news=${cache.news.length} market=${cache.market.length} museum=${cache.museum.length} visionary=${cache.visionary.length}`);
}

// ── ROUTES ──

app.get('/api/health', (req, res) => {
  res.json({ ok: true, lastUpdated: cache.lastUpdated });
});

app.get('/api/news', (req, res) => {
  const limit = parseInt(req.query.limit) || 20;
  res.json(cache.news.slice(0, limit));
});

app.get('/api/market', (req, res) => {
  const limit = parseInt(req.query.limit) || 20;
  res.json(cache.market.slice(0, limit));
});

app.get('/api/museum', (req, res) => {
  const limit = parseInt(req.query.limit) || 20;
  res.json(cache.museum.slice(0, limit));
});

app.get('/api/visionary', (req, res) => {
  const limit = parseInt(req.query.limit) || 20;
  res.json(cache.visionary.slice(0, limit));
});

app.get('/api/all', (req, res) => {
  const limit = parseInt(req.query.limit) || 10;
  res.json({
    news: cache.news.slice(0, limit),
    market: cache.market.slice(0, limit),
    museum: cache.museum.slice(0, limit),
    visionary: cache.visionary.slice(0, limit),
    lastUpdated: cache.lastUpdated,
  });
});

// Refresh every 30 minutes
cron.schedule('*/30 * * * *', refreshAllFeeds);

// Initial load
const PORT = process.env.PORT || 3721;
app.listen(PORT, () => {
  console.log(`ArtPulse feed server running on port ${PORT}`);
  refreshAllFeeds();
});
