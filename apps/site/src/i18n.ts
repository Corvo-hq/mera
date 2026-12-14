// The site's words, zh-TW and English. Every key must exist in both (i18n.test.ts).

export type Lang = "zh-TW" | "en";

const zh = {
  "meta.title": "Mera：會議紀錄，開完就寫好",
  "meta.description": "Mera 在會議中即時逐字稿、認出誰在說話、提醒你還能問什麼，會議結束時把摘要和待辦寫好。不會派機器人進會議。",
  "nav.features": "功能",
  "nav.download": "下載",
  "nav.github": "GitHub",
  "nav.theme": "切換深淺色",
  "nav.lang": "English",
  "hero.title": "開會時專心說話，紀錄交給 Mera。",
  "hero.lede": "即時逐字稿，中英混著說也聽得懂；認得出誰在說話；會議中提醒你還有什麼該問；結束時，摘要、檢討和待辦已經寫好。不會派機器人進會議。",
  "download.for": "下載 {os} 版",
  "download.also": "也有 {a} 和 {b} 版",
  "download.pick": "選擇你的系統",
  "download.github": "在 GitHub 上查看",
  "download.note.mac": "Apple 晶片與 Intel 都能用",
  "download.note.windows": "Windows 10 以上，64 位元",
  "download.note.linux": "x86_64，Wayland 與 X11",
  "features.live.title": "字幕跟著會議走",
  "features.live.body": "Zoom、Meet、Teams 播出的聲音和你的麥克風一起收。字幕視窗浮在最上層；在 Windows 和 macOS 分享整個螢幕時，對方看不到它。",
  "features.speakers.title": "知道是誰說的",
  "features.speakers.body": "同事錄過一次聲紋，之後每場會議都認得出來。沒認出的聲音，會後命名一次，下次就記得。",
  "features.report.title": "掛掉電話，紀錄已經寫好",
  "features.report.body": "摘要、目標有沒有達成、關鍵時刻和待辦。每一點都能點回逐字稿裡的原句。可以下載 Word 或 Markdown，也可以分享連結。",
  "features.projects.title": "同一個案子的會議放在一起",
  "features.projects.body": "把相關的會議和參考文件放進專案，Mera 會整理出整個案子走到哪裡。",
  "trust.bot": "不派機器人進會議，只在你的電腦上聽。",
  "trust.keys": "語音和 AI 用你自己的 API 金鑰。",
  "trust.host": "伺服器可以架在你自己的機器上。",
  "cta.title": "下一場會議就試試看。",
  "footer.rights": "© 2026 Corvo",
  "shot.alt": "Mera 桌面版的畫面",
} as const;

export type Key = keyof typeof zh;

const en: Record<Key, string> = {
  "meta.title": "Mera: meeting notes, written by the time you hang up",
  "meta.description": "Mera transcribes your meetings live, knows who is speaking, reminds you what is still worth asking, and has the summary and follow-ups ready when the meeting ends. No bot joins the call.",
  "nav.features": "Features",
  "nav.download": "Download",
  "nav.github": "GitHub",
  "nav.theme": "Switch light and dark",
  "nav.lang": "中文",
  "hero.title": "Keep your mind on the meeting. Mera keeps the notes.",
  "hero.lede": "A live transcript that follows Mandarin and English in the same sentence, knows who is speaking and reminds you what is still worth asking. When you hang up, the summary, review and follow-ups are written. No bot joins the call.",
  "download.for": "Download for {os}",
  "download.also": "Also for {a} and {b}",
  "download.pick": "Pick your system",
  "download.github": "View on GitHub",
  "download.note.mac": "Apple silicon and Intel",
  "download.note.windows": "Windows 10 or later, 64-bit",
  "download.note.linux": "x86_64, Wayland and X11",
  "features.live.title": "Captions that follow the call",
  "features.live.body": "Records what Zoom, Meet or Teams plays together with your microphone. The caption window stays on top, and on Windows and macOS it is left out when you share your whole screen.",
  "features.speakers.title": "It knows who said it",
  "features.speakers.body": "Once a colleague has recorded a voiceprint, every meeting recognises them. Name an unknown voice once after the meeting and Mera remembers it next time.",
  "features.report.title": "The notes are done when the call is",
  "features.report.body": "A summary, which goals were met, the key moments and the follow-ups. Every point links back to the words in the transcript. Download Word or Markdown, or share a link.",
  "features.projects.title": "Meetings about the same thing, together",
  "features.projects.body": "Put related meetings and reference files in a project and Mera writes up where the whole thing stands.",
  "trust.bot": "No bot in the meeting. It listens on your computer.",
  "trust.keys": "Speech and AI run on your own API keys.",
  "trust.host": "Run the server on your own machine if you like.",
  "cta.title": "Try it in your next meeting.",
  "footer.rights": "© 2026 Corvo",
  "shot.alt": "The Mera desktop app",
};

export const STRINGS: Record<Lang, Record<Key, string>> = { "zh-TW": zh, en };

/** A saved choice wins; otherwise any Chinese in the browser's languages means zh-TW, else English. */
export function pickLang(saved: string | null, languages: readonly string[]): Lang {
  if (saved === "zh-TW" || saved === "en") return saved;
  for (const l of languages) {
    if (/^zh\b/i.test(l)) return "zh-TW";
    if (/^en\b/i.test(l)) return "en";
  }
  return "en";
}

export function t(lang: Lang, key: Key, vars: Record<string, string> = {}): string {
  return STRINGS[lang][key].replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? `{${k}}`);
}
