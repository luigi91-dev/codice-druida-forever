const fs = require('node:fs/promises');
const path = require('node:path');

const FEEDS = [
  'https://www.wowhead.com/news/rss/all',
  'https://news.blizzard.com/en-us/world-of-warcraft/rss'
];

const KEYWORDS = [
  'forever',
  'druid',
  'druida',
  'balance',
  'equilibrio',
  'feral',
  'restoration',
  'recuperación',
  'moonkin',
  'lechúcico'
];

function extractItemsFromRss(xml) {
  const items = [];
  const matches = xml.matchAll(/<item>([\s\S]*?)<\/item>/gi);

  for (const m of matches) {
    const block = m[1];
    const getTag = (tag) => {
      const regex = new RegExp(
        `<${tag}[^>]*><!\\[CDATA\\[([\\s\\S]*?)\\]\\]><\\/${tag}>|<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`,
        'i'
      );
      const res = block.match(regex);
      return res ? (res[1] || res[2] || '').trim() : '';
    };

    const title = getTag('title');
    const link = getTag('link');
    const pubDate = getTag('pubDate');
    const description = getTag('description')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 320);

    if (title && link) {
      items.push({ title, link, pubDate, description });
    }
  }
  return items;
}

async function summarizeWithGemini(item, apiKey) {
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`;
    const prompt = [
      'Resume en español (máximo 2 frases claras) qué cambia para la clase Druida en World of Warcraft según esta noticia.',
      'Al final añade en una línea nueva exactamente "META_IMPACT: SI" si afecta a talentos, rotaciones o Pre-BiS, o "META_IMPACT: NO" en caso contrario.',
      `Título: ${item.title}`,
      `Extracto: ${item.description}`
    ].join('\n');

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }]
      })
    });

    if (!res.ok) return null;
    const json = await res.json();
    return json.candidates?.[0]?.content?.parts?.[0]?.text || null;
  } catch {
    return null;
  }
}

async function run() {
  const patchesPath = path.resolve('data/patches.json');
  const metaPath = path.resolve('data/meta.json');
  const reviewPath = path.resolve('data/meta-review.md');

  let patchesData = { items: [] };
  try {
    const raw = await fs.readFile(patchesPath, 'utf8');
    patchesData = JSON.parse(raw);
    if (!Array.isArray(patchesData.items)) patchesData.items = [];
  } catch {
    patchesData = { items: [] };
  }

  const existingLinks = new Set(patchesData.items.map((i) => i.link));
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  const newlyFound = [];

  for (const feedUrl of FEEDS) {
    try {
      const res = await fetch(feedUrl, {
        headers: { 'User-Agent': 'CodiceDruidaBot/4.0' }
      });
      if (!res.ok) continue;

      const xml = await res.text();
      const items = extractItemsFromRss(xml);

      for (const item of items) {
        const haystack = `${item.title} ${item.description}`.toLowerCase();
        if (KEYWORDS.some((kw) => haystack.includes(kw)) && !existingLinks.has(item.link)) {
          newlyFound.push(item);
          existingLinks.add(item.link);
        }
      }
    } catch {}
  }

  if (newlyFound.length === 0) {
    console.log('Sin parches nuevos de Druida. No se guardan cambios para evitar deploys innecesarios en Netlify.');
    return;
  }

  const metaAlerts = [];

  for (const item of newlyFound.slice(0, 5)) {
    let summary = item.description || 'Nueva actualización detectada en el feed oficial.';

    if (apiKey) {
      const aiText = await summarizeWithGemini(item, apiKey);
      if (aiText) {
        summary = aiText.replace(/META_IMPACT:\s*(SI|NO)/gi, '').trim();
        if (/META_IMPACT:\s*SI/i.test(aiText)) {
          metaAlerts.push(`- **${item.title}** ([ver noticia](${item.link})): ${summary}`);
        }
      }
    }

    const parsedDate = item.pubDate ? new Date(item.pubDate) : new Date();
    const isoDate = Number.isNaN(parsedDate.getTime())
      ? new Date().toISOString().slice(0, 10)
      : parsedDate.toISOString().slice(0, 10);

    patchesData.items.unshift({
      id: `rss-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      date: isoDate,
      title: item.title,
      link: item.link,
      summary
    });
  }

  patchesData.items = patchesData.items.slice(0, 25);
  await fs.writeFile(patchesPath, JSON.stringify(patchesData, null, 2) + '\n', 'utf8');

  const meta = {
    lastChecked: new Date().toISOString(),
    mode: apiKey ? 'RSS + IA' : 'Solo RSS',
    version: '4.0'
  };
  await fs.writeFile(metaPath, JSON.stringify(meta, null, 2) + '\n', 'utf8');

  if (metaAlerts.length > 0) {
    const md = [
      `# Revisión de Meta sugerida (${meta.lastChecked.slice(0, 10)})`,
      '',
      'La IA ha detectado noticias recientes que podrían afectar a talentos, rotaciones o equipo Pre-BiS del Druida en WoW: Forever:',
      '',
      ...metaAlerts,
      ''
    ].join('\n');
    await fs.writeFile(reviewPath, md, 'utf8');
  }

  console.log(`Comprobación completada. Nuevas entradas añadidas: ${Math.min(newlyFound.length, 5)}.`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
