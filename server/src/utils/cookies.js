// Lecture/écriture du cookie de session sans dépendance supplémentaire.
function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx < 1) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    try { out[name] = decodeURIComponent(value); } catch { out[name] = value; }
  }
  return out;
}

function readCookie(req, name) {
  return parseCookies(req?.headers?.cookie)[name] || null;
}

module.exports = { parseCookies, readCookie };
