// Queue names, shared by the page and the server's Discord posts.
export const QUEUES = {
  400: 'Normal Draft', 420: 'Ranked Solo/Duo', 430: 'Normal Blind', 440: 'Ranked Flex', 450: 'ARAM',
  480: 'Swiftplay', 490: 'Quickplay', 700: 'Clash', 710: 'Ranked 5s', 720: 'ARAM Clash', 900: 'ARURF', 1020: 'One for All',
  1300: 'Nexus Blitz', 1400: 'Ultimate Spellbook', 1700: 'Arena', 1710: 'Arena', 1740: 'Bravery Arena', 1750: 'Arena 3x6', 1900: 'URF',
  2300: 'Brawl', 2400: 'ARAM Mayhem',
};
export const queueName = (id) => QUEUES[id] ?? (id >= 800 && id < 900 ? 'Co-op vs AI' : `Queue ${id}`);
