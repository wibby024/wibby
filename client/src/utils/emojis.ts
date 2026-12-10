export interface EmojiCategory {
  id: string;
  name: string;
  icon: string;
  emojis: string[];
}

export const emojiCategories: EmojiCategory[] = [
  {
    id: 'smileys',
    name: 'Smileys',
    icon: '😀',
    emojis: [
      '😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣', '😊', '😇', '🙂', '🙃', '😉', '😌', '😍',
      '🥰', '😘', '😗', '😙', '😚', '😋', '😛', '😝', '😜', '🤪', '🤨', '🧐', '🤓', '😎', '🤩',
      '🥳', '😏', '😒', '😞', '😔', '😟', '😕', '🙁', '☹️', '😣', '😖', '😫', '😩', '🥺', '😢',
      '😭', '😤', '😠', '😡', '🤬', '🤯', '😳', '🥵', '🥶', '😱', '😨', '😰', '😥', '😓', '🤗'
    ]
  },
  {
    id: 'people',
    name: 'People',
    icon: '👋',
    emojis: [
      '👋', '🤚', '🖐', '✋', '🖖', '👌', '🤏', '✌️', '🤞', '🤟', '🤘', '🤙', '👈', '👉', '👆',
      '👇', '☝️', '👍', '👎', '✊', '👊', '🤛', '🤜', '👏', '🙌', '👐', '🤲', '🤝', '🙏', '✍️',
      '👀', '👁', '🧠', '🫀', '🫁', '🦷', '🦴', '🫂', '👤', '👥'
    ]
  },
  {
    id: 'animals',
    name: 'Animals',
    icon: '🐶',
    emojis: [
      '🐶', '🐱', '🐭', '🐹', '🐰', '🦊', '🐻', '🐼', '🐻‍❄️', '🐨', '🐯', '🦁', '🐮', '🐷', '🐸',
      '🐵', '🙈', '🙉', '🙊', '🐒', '🐔', '🐧', '🐦', '🐤', '🐣', '🐥', '🦆', '🦅', '🦉', '🦇',
      '🐺', '🐗', '🐴', '🦄', '🐝', '🪱', '🐛', '🦋', '🐌', '🐞', '🐜', '🪰', '🪲', '🪳', '🦟'
    ]
  },
  {
    id: 'food',
    name: 'Food',
    icon: '🍔',
    emojis: [
      '🍏', '🍎', '🍐', '🍊', '🍋', '🍌', '🍉', '🍇', '🍓', '🫐', '🍈', '🍒', '🍑', '🥭', '🍍',
      '🥥', '🥝', '🍅', '🍆', '🥑', '🥦', '🥬', '🥒', '🌶', '🫑', '🌽', '🥕', '🫒', '🧄', '🧅',
      '🥔', '🍠', '🥐', '🥯', '🍞', '🥖', '🥨', '🧀', '🥚', '🍳', '🧈', '🥞', '🧇', '🥓', '🥩',
      '🍗', '🍖', '🌭', '🍔', '🍟', '🍕', '🫓', '🥪', '🥙', '🧆', '🌮', '🌯', '🫔', '🥗', '🥘'
    ]
  },
  {
    id: 'activities',
    name: 'Activities',
    icon: '⚽',
    emojis: [
      '⚽', '🏀', '🏈', '⚾', '🥎', '🎾', '🏐', '🏉', '🥏', '🎱', '🪀', '🏓', '🏸', '🏒', '🏑',
      '🥍', '🏏', '🪃', '🥅', '⛳', '🪁', '🏹', '🎣', '🤿', '🥊', '🥋', '🎽', '🛹', '🛼', '🛷',
      '⛸', '🥌', '🎿', '⛷', '🏂', '🪂', '🏋️', '🤼', '🤸', '⛹️', '🤺', '🤾', '🏌️', '🏇', '🧘'
    ]
  },
  {
    id: 'travel',
    name: 'Travel',
    icon: '🚗',
    emojis: [
      '🚗', '🚕', '🚙', '🚌', '🚎', '🏎', '🚓', '🚑', '🚒', '🚐', '🛻', '🚚', '🚛', '🚜', '🦯',
      '🦽', '🦼', '🛴', '🚲', '🛵', '🏍', '🛺', '🚨', '🚔', '🚍', '🚘', '🚖', '🚡', '🚠', '🚟',
      '🚃', '🚋', '🚞', '🚝', '🚄', '🚅', '🚈', '🚂', '🚆', '🚇', '🚊', '🚉', '✈️', '🛫', '🛬'
    ]
  },
  {
    id: 'objects',
    name: 'Objects',
    icon: '💡',
    emojis: [
      '💡', '🔦', '🏮', '🪔', '💡', '🔦', '🏮', '🪔', '📕', '📖', '📗', '📘', '📙', '📚', '📓',
      '📒', '📃', '📜', '📄', '📰', '🗞', '📑', '🔖', '🏷', '💰', '🪙', '💴', '💵', '💶', '💷',
      '💸', '💳', '🧾', '✉️', '📧', '📨', '📩', '📤', '📥', '📦', '📫', '📪', '📬', '📭', '📮'
    ]
  },
  {
    id: 'symbols',
    name: 'Symbols',
    icon: '❤️',
    emojis: [
      '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎', '💔', '❣️', '💕', '💞', '💓', '💗',
      '💖', '💘', '💝', '💟', '☮️', '✝️', '☪️', '🕉', '☸️', '✡️', '🔯', '🕎', '☯️', '☦️', '🛐',
      '⛎', '♈', '♉', '♊', '♋', '♌', '♍', '♎', '♏', '♐', '♑', '♒', '♓', '🆔', '⚛️'
    ]
  }
];

// Provide search tags for emojis
const emojiTags: Record<string, string[]> = {
  '😀': ['smile', 'happy', 'grin', 'joy'],
  '😄': ['happy', 'smile', 'laugh'],
  '😂': ['laugh', 'cry', 'tears', 'joy', 'lol'],
  '🤣': ['rofl', 'laugh', 'lol', 'funny'],
  '😊': ['blush', 'smile', 'warm', 'happy'],
  '😍': ['love', 'heart', 'eyes', 'crush'],
  '🥰': ['love', 'hearts', 'affection', 'adore'],
  '😘': ['kiss', 'love', 'muah'],
  '😎': ['cool', 'sunglasses', 'chill'],
  '🥳': ['party', 'celebrate', 'birthday'],
  '🥺': ['plead', 'puppy', 'cute', 'please'],
  '😢': ['cry', 'sad', 'tear'],
  '😭': ['sob', 'cry', 'sad', 'tears'],
  '😡': ['angry', 'mad', 'rage'],
  '🤗': ['hug', 'warm', 'care'],
  '👋': ['wave', 'hi', 'hello', 'bye'],
  '👍': ['thumbs', 'up', 'like', 'approve', 'yes'],
  '👏': ['clap', 'applause', 'bravo'],
  '🙌': ['hooray', 'hands', 'celebrate'],
  '🙏': ['pray', 'please', 'thanks', 'namaste'],
  '👀': ['eyes', 'look', 'watch'],
  '❤️': ['heart', 'love', 'red'],
  '💜': ['purple', 'heart', 'wibby', 'love'],
  '💖': ['sparkle', 'heart', 'love'],
  '💔': ['broken', 'heart', 'sad'],
  '🔥': ['fire', 'hot', 'lit', 'flame'],
  '✨': ['sparkle', 'magic', 'star', 'shine'],
  '🎉': ['party', 'confetti', 'celebrate'],
  '💯': ['100', 'perfect', 'score'],
  '🐶': ['dog', 'puppy', 'pet'],
  '🐱': ['cat', 'kitty', 'pet'],
  '🍕': ['pizza', 'food'],
  '🍔': ['burger', 'food'],
  '☕': ['coffee', 'tea', 'drink', 'morning'],
  '⚽': ['soccer', 'football', 'ball', 'sport'],
  '🚗': ['car', 'auto', 'drive', 'travel'],
  '✈️': ['plane', 'flight', 'travel'],
  '💡': ['light', 'bulb', 'idea'],
  '🌈': ['rainbow', 'pride', 'color'],
  '🚀': ['rocket', 'space', 'launch'],
  '🧸': ['teddy', 'bear', 'cute']
};

export function searchEmojis(query: string): string[] {
  if (!query) return [];
  const q = query.toLowerCase();
  
  const results = new Set<string>();
  
  // Basic tag search
  for (const [emoji, tags] of Object.entries(emojiTags)) {
    if (tags.some(tag => tag.includes(q))) {
      results.add(emoji);
    }
  }
  
  // If we want a more robust search, we could iterate over all emojis 
  // but without a full metadata dictionary, it's limited.
  
  return Array.from(results);
}
