'use strict';

import { TextEdit, Range, Position } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';

interface FormatOptions {
    tabSize: number;
    insertSpaces: boolean;
}

export function formatDocument(document: TextDocument, options: FormatOptions): TextEdit[] {
    const text = document.getText();
    const formatted = formatText(text, options);
    if (formatted === text) return [];
    const endPos = document.positionAt(text.length);
    return [TextEdit.replace(Range.create(Position.create(0, 0), endPos), formatted)];
}

export function formatRange(document: TextDocument, range: Range, options: FormatOptions): TextEdit[] {
    const text = document.getText(range);
    const formatted = formatText(text, options);
    if (formatted === text) return [];
    return [TextEdit.replace(range, formatted)];
}

const PLACEHOLDER = /\x00(\d+)\x00/g;
const HEREDOC_START = /<<<\s*['"]?([A-Za-z_][A-Za-z0-9_]*)['"]?/;

// 仅按 TinyPHPGrammar 的语法结构缩进/加空格：
// 声明 + 函数体用 {}；控制流只有 if / match / for；无 PHP 标签与预处理指令。
function formatText(text: string, options: FormatOptions): string {
    const tab = options.insertSpaces ? ' '.repeat(options.tabSize) : '\t';
    const lines = text.split(/\r?\n/);
    const result: string[] = [];
    let indent = 0;
    let inBlockComment = false;
    let heredocTag: string | null = null;

    for (let raw of lines) {
        // heredoc 内容原样保留（06.字符串 §heredoc）
        if (heredocTag !== null) {
            result.push(raw);
            if (new RegExp(`^\\s*${heredocTag}(?![A-Za-z0-9_])`).test(raw)) heredocTag = null;
            continue;
        }
        const heredoc = raw.match(HEREDOC_START);
        if (heredoc) {
            result.push(raw.trim());
            heredocTag = heredoc[1];
            continue;
        }

        let trimmed = raw.trim();
        if (trimmed === '') {
            result.push('');
            continue;
        }

        // 块注释原样保留
        if (inBlockComment) {
            result.push(trimmed);
            if (trimmed.includes('*/')) inBlockComment = false;
            continue;
        }
        if (trimmed.startsWith('/*')) {
            result.push(trimmed);
            if (!trimmed.includes('*/')) inBlockComment = true;
            continue;
        }

        const closes = (trimmed.match(/^\}+/) || [''])[0].length;
        indent = Math.max(0, indent - closes);

        const { code, comment } = splitLineComment(trimmed);
        const tokens: string[] = [];
        let protectedCode = protectStrings(code, tokens);
        protectedCode = applySpacing(protectedCode);
        const body = restoreStrings(protectedCode, tokens);
        result.push(tab.repeat(indent) + (comment ? (body ? body + ' ' : '') + comment : body));

        const opens = (protectedCode.match(/\{/g) || []).length;
        const allCloses = (protectedCode.match(/\}/g) || []).length;
        indent = Math.max(0, indent + opens - (allCloses - closes));
    }

    return result.join('\n');
}

function splitLineComment(line: string): { code: string; comment: string } {
    let quote: '"' | "'" | null = null;
    let escape = false;
    for (let i = 0; i < line.length - 1; i++) {
        const ch = line[i];
        if (escape) { escape = false; continue; }
        if (ch === '\\') { escape = true; continue; }
        if (quote) {
            if (ch === quote) quote = null;
            continue;
        }
        if (ch === '"' || ch === "'") { quote = ch; continue; }
        if (ch === '/' && line[i + 1] === '/') {
            return { code: line.substring(0, i).trim(), comment: line.substring(i).trim() };
        }
    }
    return { code: line, comment: '' };
}

function protectStrings(code: string, tokens: string[]): string {
    return code.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, m => {
        tokens.push(m);
        return `\x00${tokens.length - 1}\x00`;
    });
}

function restoreStrings(code: string, tokens: string[]): string {
    return code.replace(PLACEHOLDER, (_, i) => tokens[parseInt(i, 10)]);
}

function applySpacing(code: string): string {
    // 成员访问紧贴；?-> 先于 ->，避免被拆开
    code = code.replace(/\s*\?->\s*/g, '?->');
    code = code.replace(/\s*->\s*/g, '->');
    code = code.replace(/\s*::\s*/g, '::');

    // 自增自减与下标紧贴
    code = code.replace(/\s*\+\+\s*(?=\$|[\w\]])/g, '++');
    code = code.replace(/\s*--\s*(?=\$|[\w\]])/g, '--');
    code = code.replace(/(?:\$|[\]\)])\s*\+\+/g, m => m.replace(/\s+/g, ''));
    code = code.replace(/(?:\$|[\]\)])\s*--/g, m => m.replace(/\s+/g, ''));
    code = code.replace(/(\$[A-Za-z_]\w*|\])\s*\[/g, '$1[');

    // 控制关键字：单一循环关键字 for；match 与 if 一样加空格
    code = code.replace(/\b(if|for|match)\s*\(/g, '$1 (');
    code = code.replace(/\)\s*\{/g, ') {');
    code = code.replace(/(:\s*[A-Za-z_?&(\[][^\s{}]*)\s*\{/g, '$1 {');
    code = code.replace(/\belse\s*\{/g, 'else {');
    code = code.replace(/\}\s*(else|for)\b/g, '} $1');
    code = code.replace(/\belse\s+if\b/g, 'else if');

    // 单等号先处理，避免把 == 拆成 = =（lookaround 跳过复合运算符）
    code = code.replace(/(?<![=!<>+\-*\/%])=(?![=>])/g, ' = ');

    // 双字符运算符与赋值（规范内：== != <= >= && || |> => += -= *= /= %=）
    code = code.replace(/\s*(==|!=|<=|>=|&&|\|\||\|>|=>|\+=|-=|\*=|\/=|%=)\s*/g, ' $1 ');

    // 算术与一元运算；.. 区间按规范写法保持紧贴
    code = code.replace(/([\)\$\w\]])\s*\+([^+]|$)/g, '$1 + $2');
    code = code.replace(/([\)\$\w\]])\s*-(?!-|>)([^-]|$)/g, '$1 - $2');
    code = code.replace(/([\)\$\w\]])\s*([*/%])(?![=])/g, '$1 $2 ');
    code = code.replace(/([\s(,!&|?(])!\s+/g, '$1!');
    code = code.replace(/^!\s+/, '!');

    // 取引用 & 紧贴变量；单独 & 不是位运算符，不加空格规则
    code = code.replace(/(?<!&)\s*&\s*(\$[A-Za-z_])/g, ' &$1');

    // 成员判断与错误兜底：in / !in / or 两侧留空格（用 \b 避免命中 int/interface）
    code = code.replace(/\s+(!in|in)\s+/g, ' $1 ');
    code = code.replace(/\s+or\s+\{/g, ' or {');

    // 分隔符与类型标注冒号（$name: type、): type）
    code = code.replace(/(\$[A-Za-z_]\w*)\s*:\s*(?=[A-Za-z_?&(\[])/g, '$1: ');
    code = code.replace(/(\))\s*:\s*(?=[A-Za-z_?&(\[])/g, '): ');
    code = code.replace(/,(\S)/g, ', $1');
    code = code.replace(/;\s+/g, '; ');

    // 关键字多空格压缩（不含 abstract/final/readonly/trait 等规范外关键字）
    code = code.replace(
        /\b(fn|function|class|struct|interface|enum|case|return|new|extends|implements|public|protected|private|static|const|var|use|namespace|match|break|continue|if|else|for|as|goto|in|or)\s{2,}/g,
        '$1 '
    );
    code = code.replace(/\b(return|new)\b\s*(?=[\$\w'"(\x00])/g, '$1 ');

    // 函数调用紧贴（控制关键字例外）
    code = code.replace(/\b([A-Za-z_]\w*)\s+\(/g, (m, name) =>
        ['if', 'for', 'match', 'else', 'return', 'new'].includes(name) ? m : `${name}(`);

    // 合并重复空格（字符串已被占位符保护）
    code = code.replace(/[ \t]{2,}/g, ' ');
    return code.trim();
}
