/** Built-in trivia questions, word race words, and answer matching for the games feature. */

export interface TriviaQuestion {
  q: string;
  /** Accepted answers. The first one is shown when time runs out. */
  a: string[];
}

export const TRIVIA_BANK: TriviaQuestion[] = [
  { q: "What is the capital of France?", a: ["Paris"] },
  { q: "How many legs does a spider have?", a: ["8"] },
  { q: "What planet is known as the Red Planet?", a: ["Mars"] },
  { q: "What is the largest ocean on Earth?", a: ["Pacific", "Pacific Ocean"] },
  { q: "How many continents are there?", a: ["7"] },
  { q: "What is the freezing point of water in Celsius?", a: ["0", "0 degrees", "0c"] },
  { q: "What gas do plants breathe in that humans breathe out?", a: ["Carbon dioxide", "CO2"] },
  { q: "What is the tallest animal in the world?", a: ["Giraffe"] },
  { q: "How many days are in a leap year?", a: ["366"] },
  { q: "What is the largest planet in our solar system?", a: ["Jupiter"] },
  { q: "Which animal is known as the King of the Jungle?", a: ["Lion"] },
  { q: "What color do you get when you mix blue and yellow?", a: ["Green"] },
  { q: "How many sides does a hexagon have?", a: ["6"] },
  { q: "What is the capital of Japan?", a: ["Tokyo"] },
  { q: "What is the chemical symbol for gold?", a: ["Au"] },
  { q: "Who painted the Mona Lisa?", a: ["Leonardo da Vinci", "da Vinci", "Leonardo", "Davinci"] },
  { q: "What is the fastest land animal?", a: ["Cheetah"] },
  { q: "How many minutes are in an hour?", a: ["60"] },
  { q: "What is the largest mammal in the world?", a: ["Blue whale", "Whale"] },
  { q: "What is the hardest natural substance?", a: ["Diamond", "Diamonds"] },
  { q: "Which country is home to the kangaroo?", a: ["Australia"] },
  { q: "How many players are on a soccer team on the field?", a: ["11"] },
  { q: "What is the main ingredient in guacamole?", a: ["Avocado", "Avocados"] },
  { q: "What is the closest star to Earth?", a: ["The Sun", "Sun"] },
  { q: "How many strings does a standard guitar have?", a: ["6"] },
  { q: "What is the capital of Italy?", a: ["Rome"] },
  { q: "In which country are the pyramids of Giza?", a: ["Egypt"] },
  { q: "What do bees make?", a: ["Honey"] },
  { q: "How many hours are in a day?", a: ["24"] },
  { q: "What is the boiling point of water in Celsius?", a: ["100", "100 degrees", "100c"] },
  { q: "What is the smallest prime number?", a: ["2"] },
  { q: "Which planet has the most famous rings?", a: ["Saturn"] },
  { q: "What is the longest river in Africa?", a: ["Nile", "The Nile", "Nile River"] },
  { q: "What is the capital of Canada?", a: ["Ottawa"] },
  { q: "How many colors are in a rainbow?", a: ["7"] },
  { q: "What is a baby cat called?", a: ["Kitten"] },
  { q: "What is a baby dog called?", a: ["Puppy", "Pup"] },
  { q: "What do caterpillars turn into?", a: ["Butterfly", "Butterflies", "Moth"] },
  { q: "What is the largest desert in the world (hot or cold)?", a: ["Antarctica", "Antarctic", "Antarctic Desert"] },
  { q: "How many bones are in the adult human body?", a: ["206"] },
  { q: "What is the square root of 64?", a: ["8"] },
  { q: "What is 12 times 12?", a: ["144"] },
  { q: "Which ocean lies between Africa and Australia?", a: ["Indian", "Indian Ocean"] },
  { q: "What is the capital of Spain?", a: ["Madrid"] },
  { q: "What is the name of the toy cowboy in Toy Story?", a: ["Woody"] },
  { q: "What is the name of Mickey Mouse's dog?", a: ["Pluto"] },
  { q: "Which metal is liquid at room temperature?", a: ["Mercury"] },
  { q: "What is the largest country by area?", a: ["Russia"] },
  { q: "What is the most spoken language in Brazil?", a: ["Portuguese"] },
  { q: "How many weeks are in a year?", a: ["52"] },
  { q: "What is the capital of Germany?", a: ["Berlin"] },
  { q: "What fruit keeps the doctor away if you eat one a day?", a: ["Apple", "An apple"] },
  { q: "Which instrument has 88 keys?", a: ["Piano"] },
  { q: "What is the opposite of north?", a: ["South"] },
  { q: "What shape has three sides?", a: ["Triangle"] },
  { q: "Which bird is a symbol of peace?", a: ["Dove"] },
  { q: "What is the frozen form of water called?", a: ["Ice"] },
  { q: "What is the name of the fairy in Peter Pan?", a: ["Tinker Bell", "Tinkerbell"] },
  { q: "Which planet is closest to the Sun?", a: ["Mercury"] },
  { q: "How many cents are in a US dollar?", a: ["100"] },
  { q: "What is the capital of the United Kingdom?", a: ["London"] },
  { q: "How many zeros are in one million?", a: ["6"] },
  { q: "What animal is known for changing its color to blend in?", a: ["Chameleon"] },
  { q: "What is the biggest organ of the human body?", a: ["Skin", "The skin"] },
  { q: "In what sport do you score a touchdown?", a: ["Football", "American football"] },
  { q: "What is the color of an emerald?", a: ["Green"] },
  { q: "Which famous ship sank in 1912?", a: ["Titanic", "The Titanic", "RMS Titanic"] },
  { q: "How many players are on a basketball team on the court?", a: ["5"] },
  { q: "What is the main language spoken in Mexico?", a: ["Spanish"] },
  { q: "What is the plural of mouse?", a: ["Mice"] },
];

/** Built-in word race words (family friendly, easy to type). */
export const WORD_BANK: string[] = [
  "banana", "rainbow", "keyboard", "elephant", "pineapple", "chocolate", "volcano", "dinosaur", "penguin",
  "butterfly", "spaceship", "waterfall", "snowflake", "sandwich", "dragon", "pirate", "treasure", "jungle",
  "pumpkin", "giraffe", "lightning", "umbrella", "popcorn", "kangaroo", "telescope", "avalanche", "marshmallow",
  "skateboard", "octopus", "lemonade", "hamburger", "astronaut", "moonlight", "sunflower", "thunder", "backpack",
  "football", "basketball", "strawberry", "crocodile", "fireworks", "trampoline", "bicycle", "cupcake",
  "lighthouse", "spaghetti", "watermelon", "adventure", "microphone", "controller", "headphones", "streamer",
  "champion", "victory", "rocket", "galaxy", "unicorn", "pancake", "zebra", "puzzle",
];

const ONES: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19,
};
const TENS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const SCALES: Record<string, number> = { hundred: 100, thousand: 1000, million: 1000000 };

function isNumberWord(w: string): boolean {
  return w in ONES || w in TENS || w in SCALES;
}

/** Turns runs of number words into digits: "two hundred and six" -> "206". */
export function numberWordsToDigits(text: string): string {
  const words = text.split(" ").filter(Boolean);
  const out: string[] = [];
  let i = 0;
  while (i < words.length) {
    if (!isNumberWord(words[i]) || words[i] in SCALES) {
      out.push(words[i]);
      i++;
      continue;
    }
    let total = 0;
    let current = 0;
    let j = i;
    while (j < words.length) {
      const w = words[j];
      if (w in ONES) current += ONES[w];
      else if (w in TENS) current += TENS[w];
      else if (w === "hundred") current = (current || 1) * 100;
      else if (w in SCALES) {
        total += (current || 1) * SCALES[w];
        current = 0;
      } else if (w === "and" && j + 1 < words.length && isNumberWord(words[j + 1]) && j > i) {
        // "two hundred and six"
      } else break;
      j++;
    }
    out.push(String(total + current));
    i = j;
  }
  return out.join(" ");
}

/**
 * Normalizes an answer for comparing: lowercase, no accents, no punctuation, number words as digits,
 * no leading "the/a/an", then all spaces removed.
 */
export function normalizeAnswer(text: string): string {
  let t = String(text ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\[emote:\d+:[^\]]*\]/g, " ")
    .replace(/&/g, " and ")
    .replace(/(\d),(?=\d{3}\b)/g, "$1")
    .replace(/['‘’`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  t = numberWordsToDigits(t);
  t = t.replace(/^(the|a|an) (?=\S)/, "");
  return t.replace(/ /g, "");
}

/** True if a chat message is one of the accepted trivia answers (forgiving about case, spaces, punctuation, "s"). */
export function triviaMatches(message: string, answers: string[]): boolean {
  const m = normalizeAnswer(message);
  if (!m) return false;
  for (const ans of answers) {
    const a = normalizeAnswer(ans);
    if (!a) continue;
    if (m === a) return true;
    if (a.length >= 4 && (m === a + "s" || m + "s" === a || m === a + "es")) return true;
  }
  return false;
}

/** Word race: the exact word or phrase, ignoring case and extra spaces. */
export function normalizeWord(text: string): string {
  return String(text ?? "").toLowerCase().replace(/\s+/g, " ").trim();
}

export function wordMatches(message: string, word: string): boolean {
  const w = normalizeWord(word);
  return w.length > 0 && normalizeWord(message) === w;
}

/** Shuffles the letters of each word (keeps word order and spaces). Tries to make it look different. */
export function scramble(text: string, rand: () => number = Math.random): string {
  const shuffleWord = (w: string) => {
    const chars = [...w];
    for (let i = chars.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return chars.join("");
  };
  const words = normalizeWord(text).toUpperCase().split(" ");
  let best = words.join(" ");
  for (let attempt = 0; attempt < 10; attempt++) {
    const s = words.map(shuffleWord).join(" ");
    best = s;
    if (s !== words.join(" ")) break;
  }
  return best;
}

/** Picks a random item, avoiding the recently used ones when possible. */
export function pickRandom<T>(items: T[], avoid: (item: T) => boolean = () => false, rand: () => number = Math.random): T {
  const fresh = items.filter((x) => !avoid(x));
  const pool = fresh.length ? fresh : items;
  return pool[Math.floor(rand() * pool.length)];
}
