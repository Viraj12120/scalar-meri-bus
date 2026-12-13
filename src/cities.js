const aliases = {
  delhi: ['delhi', 'दिल्ली'],
  pune: ['pune', 'puni', 'poona', 'पुणे', 'पुने', 'पूने', 'पुनी', 'पूनी', 'पुण्यात',
    'पुण्यामध्ये', 'pimpri', 'pimpri chinchwad', 'पिंपरी चिंचवड'],
  mumbai: ['mumbai', 'bombay', 'मुंबई', 'मुम्बई']
};

function normalized(value) {
  return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function matchSpokenCity(text, cities) {
  const spoken = ' ' + normalized(text) + ' ';
  const matches = cities.filter(city => [city.name, ...(aliases[city.id] || [])].some(name => {
    const alias = normalized(name);
    return alias && spoken.includes(' ' + alias + ' ');
  }));
  return matches.length === 1 ? matches[0] : undefined;
}
