// frontend/css/tokens.css の文字と地（と、フォーカス枠などの非テキスト）のコントラスト比（WCAG）を、ライト・ダークの両方で確かめる。
// 使い方: node scripts/contrast.mjs   （基準（文字 4.5、非テキスト 3）未満の組が 1 つでもあれば終了コード 1）
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, '..', 'frontend', 'css', 'tokens.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');

// :root { ... } を 2 つ（ライト = @media の外、ダーク = @media (prefers-color-scheme: dark) の中）に分ける
const darkStart = css.indexOf('@media (prefers-color-scheme: dark)');
const lightCss = darkStart < 0 ? css : css.slice(0, darkStart);
const darkCss = darkStart < 0 ? '' : css.slice(darkStart);

function parseVars(text) {
    const vars = {};
    for (const m of text.matchAll(/--([a-z0-9-]+)\s*:\s*([^;]+);/g)) vars[m[1]] = m[2].trim();
    return vars;
}
const light = parseVars(lightCss);
const dark = { ...light, ...parseVars(darkCss) }; // ダークで上書きされない変数はライトの値

function hslToRgb(h, s, l) {
    s /= 100; l /= 100;
    const k = (n) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return [f(0) * 255, f(8) * 255, f(4) * 255];
}

// #hex / hsl(H S% L%) / var(--x) を [r,g,b]（0-255）にする。解決できなければ null
function resolve(vars, name, depth = 0) {
    const v = vars[name];
    if (v === undefined || depth > 8) return null;
    let m;
    if ((m = v.match(/^var\(--([a-z0-9-]+)\)$/))) return resolve(vars, m[1], depth + 1);
    if ((m = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i))) {
        let h = m[1];
        if (h.length === 3) h = [...h].map((c) => c + c).join('');
        return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    }
    if ((m = v.match(/^hsl\(\s*([\d.]+)\s+([\d.]+)%\s+([\d.]+)%\s*\)$/))) {
        return hslToRgb(+m[1], +m[2], +m[3]);
    }
    return null;
}

const lum = ([r, g, b]) => {
    const c = [r, g, b].map((x) => {
        x /= 255;
        return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
};

const PAIRS = [
    'ink/bg', 'ink/surface', 'ink-muted/bg', 'ink-muted/surface',
    'accent-text/bg', 'accent-text/surface', 'accent-text/blue-soft',
    'accent-text-hover/bg', 'accent-text-hover/surface', 'accent-text-hover/blue-soft',
    'on-blue/blue', 'on-blue/blue-hover',
    'card-text/danger', 'card-text/warning', 'card-text/success', 'card-text/info',
    'success-ink/surface', 'danger-ink/surface',
    'on-status-ink/success-ink', 'on-status-ink/danger-ink',
];
// 文字ではない部品（フォーカス枠・選択中の枠）は 3:1 でよい
const NON_TEXT_PAIRS = [
    'focus-ring/bg', 'focus-ring/surface', 'focus-ring/blue-soft',
];

let failed = 0;
for (const [label, vars] of [['ライト', light], ['ダーク', dark]]) {
    console.log(`\n[${label}]`);
    for (const [pair, min] of [...PAIRS.map((p) => [p, 4.5]), ...NON_TEXT_PAIRS.map((p) => [p, 3])]) {
        const [fg, bg] = pair.split('/');
        const a = resolve(vars, fg), b = resolve(vars, bg);
        if (!a || !b) {
            console.log(`  ${pair.padEnd(30)} 無い`);
            failed++;
            continue;
        }
        const r = ratio(a, b);
        const ok = r >= min;
        if (!ok) failed++;
        console.log(`  ${pair.padEnd(30)} ${r.toFixed(2).padStart(6)}  ${ok ? 'OK' : 'NG (4.5 未満)'}`);
    }
}
console.log(failed ? `\n${failed} 件が基準未満（文字 4.5:1・非テキスト 3:1）` : '\n全て基準以上（文字 4.5:1・非テキスト 3:1）');
process.exit(failed ? 1 : 0);
