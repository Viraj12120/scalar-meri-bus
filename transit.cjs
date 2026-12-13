const { readFileSync } = require('node:fs');

const letters = {
  'अ':'a', 'आ':'a', 'इ':'i', 'ई':'i', 'उ':'u', 'ऊ':'u', 'ए':'e', 'ऐ':'ai', 'ओ':'o', 'औ':'au', 'ऋ':'ri',
  'ा':'a', 'ि':'i', 'ी':'i', 'ु':'u', 'ू':'u', 'े':'e', 'ै':'ai', 'ो':'o', 'ौ':'au', 'ृ':'ri',
  'क':'k', 'ख':'kh', 'ग':'g', 'घ':'gh', 'ङ':'ng', 'च':'ch', 'छ':'ch', 'ज':'j', 'झ':'jh', 'ञ':'ny',
  'ट':'t', 'ठ':'th', 'ड':'d', 'ढ':'dh', 'ण':'n', 'त':'t', 'थ':'th', 'द':'d', 'ध':'dh', 'न':'n',
  'प':'p', 'फ':'f', 'ब':'b', 'भ':'bh', 'म':'m', 'य':'y', 'र':'r', 'ल':'l', 'व':'v', 'श':'sh', 'ष':'sh',
  'स':'s', 'ह':'h', 'ळ':'l', 'ॲ':'a', 'ऑ':'o', '०':'0', '१':'1', '२':'2', '३':'3', '४':'4', '५':'5', '६':'6', '७':'7', '८':'8', '९':'9', 'ं':'n', 'ँ':'n', 'ः':'h', '़':'', '्':''
};

function stopQuery(value) {
  return value.normalize('NFKC').toLowerCase().replace(/[’‘]/g, "'")
    .replace(/^(?:my (?:bus )?stop is |i(?: am|'m) (?:boarding )?at |i (?:want|need) to go to |i(?: am|'m) going to |take me to |go to |from |to |please |मुझे\s+|मला\s+|मी\s+|मैं\s+)/, '')
    .replace(/\s+(?:jaana hai|jana hai|pe hoon|par hoon|जाना है|पर हूँ|पर हूं|जायचं आहे|जायचे आहे|जायचंय|इथे आहे|येथे आहे)[.!?।]*$/, '')
    .replace(/\s+(?:bus stop|bus stand|please)[.!?]*$/, '')
    .replace(/./gu, letter => letters[letter] ?? letter)
    .replace(/[^a-z0-9]+/g, ' ').trim().replace(/\bsector\b/g, 'sec');
}

const sound = word => word.replace(/ph/g, 'f').replace(/w/g, 'v').replace(/([a-z])\1+/g, '$1')
  .replace(/(?<=.)[aeiou]/g, '');

function phoneticKey(words) {
  return sound(words.replace(/ /g, '')
    .replace(/dge/g, 'j').replace(/c(?=[^eiy]|$)|q/g, 'k').replace(/z/g, 's')
    .replace(/([bdgktp])h/g, '$1')).replace(/r(?=s)/g, '').replace(/([a-z])\1+/g, '$1');
}

function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (const [index, letter] of [...a].entries()) {
    const next = [index + 1];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (letter === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

function createTransit(data) {
  const stops = new Map(), byName = new Map(), groupByPlatform = new Map(), boardings = new Map();
  const networks = data?.networks ?? (data ? [{ id: 'delhi', name: 'Delhi' }] : []);
  const metrics = { ready: Boolean(data), version: data?.version ?? '', routes: 0, stops: 0, patterns: 0,
    networks: networks.map(network => ({ ...network, stops: 0, routes: 0 })) };

  for (const [id, [name, code, lat, lon, network = 'delhi']] of Object.entries(data?.stops ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    const key = stopQuery(name);
    const groupKey = network + ':' + key;
    const neighbors = byName.get(groupKey) ?? [];
    let group = neighbors.find(stop => Math.hypot((lat - stop.lat) * 111000, (lon - stop.lon) * 97000) <= 120);
    if (!group) {
      group = { id, name, code, lat, lon, network, key, groupKey, words: key.split(' ') };
      neighbors.push(group);
      byName.set(groupKey, neighbors);
      stops.set(id, group);
    }
    groupByPlatform.set(id, group.id);
  }
  for (const stop of stops.values()) {
    stop.label = byName.get(stop.groupKey).length === 1 ? stop.name : stop.name + ' (stop ' + (stop.code || stop.id) + ')';
    stop.phonetics = stop.words.map(sound);
    stop.phrases = new Set();
    for (let from = 0; from < stop.words.length; from++) {
      for (let to = from + 1; to <= Math.min(from + 4, stop.words.length); to++) {
        stop.phrases.add(phoneticKey(stop.words.slice(from, to).join(' ')));
      }
    }
  }

  const options = new Map(), arrivals = new Map(), routeIds = new Set();
  for (const [index, [routeId, headsign, sequence]] of (data?.patterns ?? []).entries()) {
    const [number, operator] = data.routes[routeId];
    const direction = headsign || data.stops[sequence.at(-1)[0]][0];
    routeIds.add(routeId);
    for (const [position, [platformId, pickup, drop]] of sequence.entries()) {
      const origin = groupByPlatform.get(platformId);
      if (drop && position > 0) {
        if (!arrivals.has(origin)) arrivals.set(origin, []);
        arrivals.get(origin).push({ number, operator, direction, sequence, position });
      }
      if (!pickup || position + 1 === sequence.length) continue;
      const id = index + '-' + position;
      const option = { id, number, operator, direction, origin, position, sequence };
      if (!boardings.has(origin)) boardings.set(origin, []);
      boardings.get(origin).push(option);
    }
  }
  const used = new Set((data?.patterns ?? []).flatMap(([, , sequence]) => sequence.map(([id]) => groupByPlatform.get(id))));
  for (const [origin, items] of boardings) {
    const unique = new Map();
    for (const item of items) {
      const tail = item.sequence.slice(item.position + 1);
      const key = JSON.stringify([item.number, item.operator, item.direction, tail.map(([id, , drop]) => [groupByPlatform.get(id), drop])]);
      if (!unique.has(key)) unique.set(key, item);
    }
    const list = [...unique.values()];
    boardings.set(origin, list);
    for (const item of list) options.set(item.id, item);
  }
  metrics.routes = routeIds.size;
  metrics.stops = used.size;
  metrics.patterns = data?.patterns.length ?? 0;

  for (const network of metrics.networks) {
    network.stops = [...stops.values()].filter(stop => stop.network === network.id && used.has(stop.id)).length;
    network.routes = [...routeIds].filter(id => network.id === 'delhi' ? !id.includes('-') ||
      !networks.some(other => other.id !== 'delhi' && id.startsWith(other.id + '-')) : id.startsWith(network.id + '-')).length;
  }

  function search(raw, originOnly = false, network = '') {
    const q = stopQuery(raw);
    if (q.length < 2) return [];
    const words = q.split(' ');
    const phonetic = words.map(sound);
    const key = phoneticKey(q);
    const score = stop => {
      if (stop.code?.toLowerCase() === q || stop.key === q) return 100;
      if (stop.key.startsWith(q + ' ')) return 82;
      if (stop.key.includes(q)) return 74;
      if (words.every(word => stop.words.some(token => token.startsWith(word)))) return 67;
      if (phonetic.every(word => word && stop.phonetics.includes(word))) return 60;
      if (key.length >= 4 && q.length >= 7 && stop.phrases.has(key)) return 56;
      if (words.length > 1 && words.every(word => stop.words.some(token =>
        word === token || (word.length >= 4 && Math.abs(word.length - token.length) <= 1 && distance(word, token) <= 1)))) return 50;
      if (key.length >= 4 && q.length >= 6 && [...stop.phrases].some(candidate =>
        candidate.length === key.length + 1 && candidate.startsWith(key))) return 42;
      if (key.length >= 5 && q.length >= 7 && [...stop.phrases].some(candidate =>
        Math.abs(candidate.length - key.length) <= 1 && distance(key, candidate) <= 1)) return 36;
      return 0;
    };
    return [...stops.values()].filter(stop => used.has(stop.id) && (!network || stop.network === network) && (!originOnly || boardings.has(stop.id)))
      .map(stop => [stop, score(stop)]).filter(([, rank]) => rank > 0)
      .sort(([a, x], [b, y]) => y - x || a.name.length - b.name.length || a.name.localeCompare(b.name))
      .slice(0, 6).map(([stop]) => publicStop(stop));
  }

  function publicStop(stop) {
    return stop && { id: stop.id, name: stop.name, label: stop.label, network: stop.network };
  }

  function remaining(item) {
    return [...new Set(item.sequence.slice(item.position + 1).filter(([, , drop]) => drop)
      .map(([platform]) => groupByPlatform.get(platform)))];
  }

  function details(item) {
    const upcoming = remaining(item);
    return { id: item.id, number: item.number, operator: item.operator, direction: item.direction,
      next: stops.get(upcoming[0])?.name };
  }

  function direct(origin, destination) {
    const unique = new Map();
    for (const item of boardings.get(origin) ?? []) {
      if (!remaining(item).includes(destination)) continue;
      const key = JSON.stringify([item.number, item.operator, item.direction]);
      if (!unique.has(key)) unique.set(key, details(item));
    }
    return [...unique.values()].sort((a, b) => a.number.localeCompare(b.number, 'en', { numeric: true }));
  }

  function viaOneStop(origin, destination) {
    const first = new Map();
    for (const item of boardings.get(origin) ?? []) {
      for (let i = item.position + 1; i < item.sequence.length; i++) {
        const [platform, , drop] = item.sequence[i];
        const mid = groupByPlatform.get(platform);
        const hops = i - item.position;
        if (drop && mid !== origin && mid !== destination && (!first.has(mid) || first.get(mid).hops > hops)) {
          first.set(mid, { item, hops });
        }
      }
    }
    let best;
    for (const item of arrivals.get(destination) ?? []) {
      for (let i = item.position - 1; i >= 0; i--) {
        const [platform, pickup] = item.sequence[i];
        const mid = groupByPlatform.get(platform);
        const earlier = first.get(mid);
        if (!pickup || !earlier) continue;
        const hops = earlier.hops + item.position - i;
        if (!best || hops < best.hops) {
          best = { hops, stop: publicStop(stops.get(mid)), first: details(earlier.item),
            second: { number: item.number, direction: item.direction, operator: item.operator } };
        }
      }
    }
    return best ?? null;
  }

  function routesAt(origin, query) {
    const q = query.toLowerCase().replace(/[^a-z0-9]/g, '');
    const items = boardings.get(origin) ?? [];
    return items.filter(item => (item.number + item.direction).toLowerCase().replace(/[^a-z0-9]/g, '').includes(q))
      .sort((a, b) => Number(b.number.toLowerCase() === q) - Number(a.number.toLowerCase() === q)
        || a.number.localeCompare(b.number, 'en', { numeric: true })).slice(0, 12).map(details);
  }

  function boarding(origin, optionId) {
    const item = options.get(optionId);
    if (!item || item.origin !== origin) return null;
    return { ...details(item), origin, stops: remaining(item) };
  }

  return { metrics, search, publicStop: id => used.has(id) ? publicStop(stops.get(id)) : null,
    direct, viaOneStop, routesAt, boarding };
}

function loadTransit(path) {
  try {
    return createTransit(JSON.parse(readFileSync(path, 'utf8')));
  } catch (error) {
    console.error('Bus routes could not load:', error.message);
    return createTransit();
  }
}
module.exports = { createTransit, loadTransit };
