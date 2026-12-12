'use strict';

import * as fs from 'fs';
import * as path from 'path';

// ============================================================================
// 自定义符号文档索引：扫描工作目录与编译器 lib/ 下的 .tp 文件，
// 解析 /** ... */ docblock 紧邻的函数/方法声明，供 hover 兜底使用。
// 内置词表（tinyphp-parser）查不到时用这里的索引。
// ============================================================================

export interface CustomDoc {
    /** Markdown 形式的悬停内容（docblock 正文 + 签名） */
    markdown: string;
    /** 来源文件（用于标注） */
    file: string;
}

/** 符号名 → 文档（同名取首次命中；类名::方法名 另存带限定键） */
let docIndex = new Map<string, CustomDoc>();
/** 已索引的文件路径 → 内容哈希（增量跳过未变更文件） */
const indexedFiles = new Map<string, string>();

function simpleHash(s: string): string {
    let h = 0;
    for (let i = 0; i < s.length; i++) {
        h = ((h << 5) - h + s.charCodeAt(i)) | 0;
    }
    return String(h);
}

/** 把 docblock 原始文本整理为 Markdown（与内置函数 hover 格式一致） */
function formatDocblock(raw: string): string {
    const lines = raw
        .split(/\r?\n/)
        .map(line => line.replace(/^\s*\/\*\*\s?/, '').replace(/^\s*\*\/?\s?/, '').trimEnd());

    // 去掉首尾空行
    while (lines.length && !lines[0].trim()) lines.shift();
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();

    const desc: string[] = [];
    const params: { name: string; description: string }[] = [];
    let returnType = '';
    let returnDesc = '';

    for (const line of lines) {
        const text = line.trim();
        if (!text) continue;
        const tag = text.match(/^@(param|return|throws?)\b\s*(.*)$/);
        if (tag && tag[1] === 'param') {
            // @param [type] $name 描述 —— 末个 $name 为参数名，其后为描述
            // 类型可含空格/逗号/括号（如 fn(u8[], int): bool），故从右向左找 $name
            const allVars = [...tag[2].matchAll(/\$\w+/g)];
            if (allVars.length) {
                const last = allVars[allVars.length - 1];
                const before = tag[2].slice(0, last.index).trim();
                const after = tag[2].slice(last.index! + last[0].length).trim();
                params.push({ name: last[0], description: [before, after].filter(Boolean).join(' ') });
            } else params.push({ name: '', description: tag[2] });
        } else if (tag && /^return/.test(tag[1])) {
            const m = tag[2].match(/^(\S+)\s*(.*)$/);
            if (m) { returnType = m[1]; returnDesc = m[2]; }
            else returnDesc = tag[2];
        } else if (tag && /^throws/.test(tag[1])) {
            desc.push(`**@throws** ${tag[2]}`);
        } else {
            desc.push(text);
        }
    }

    // 签名由调用方拼在顶部（### 签名），这里只产出描述 + 参数 + 返回值
    let md = desc.join('  \n'); // 正文硬换行
    if (params.length) {
        md += '\n\n**参数:**\n\n';
        for (const p of params) {
            md += p.name ? `- \`${p.name}\` — ${p.description}\n` : `- ${p.description}\n`;
        }
    }
    if (returnType || returnDesc) {
        md += `\n**返回值:** \`${returnType}\`${returnDesc ? ' — ' + returnDesc : ''}`;
    }
    return md.trim();
}

/**
 * 解析单个 .tp 文件内容，返回新发现的文档条目。
 * 支持：
 *   /** docblock *\/
 *   function name(...)   /   public function name(...)
 * 以及类方法（类名由 class/struct 声明行推断，索引 `Class::method` 键）。
 */
export function parseDocumentDocs(text: string, file: string): Map<string, CustomDoc> {
    const found = new Map<string, CustomDoc>();
    const lines = text.split(/\r?\n/);

    let currentClass = '';
    let docLines: string[] = [];
    let inDoc = false;

    const flush = (signature: string, lineIndex: number) => {
        const m = signature.match(/\bfunction\s+([A-Za-z_]\w*)\s*\(/);
        if (!m) return;
        const name = m[1];
        const raw = docLines.join('\n');
        const doc = formatDocblock(raw);
        // 与内置函数 hover 同格式：### 签名 → 描述 → **参数:** 列表 → **返回值:**
        // 签名去掉可见性/function 前缀，与内置词表的 "name(...): Type" 一致
        const sigDisplay = signature.trim().replace(/^(?:(?:public|protected|private|static|extern)\s+)*function\s+/, '').replace(/\s*\{\s*$/, '');
        const value = `### ${sigDisplay}\n\n` + (doc ? doc + '\n\n' : '') + `_来源: ${path.basename(file)}:${lineIndex + 1}_`;
        const entry: CustomDoc = { markdown: value, file };
        // 短名优先存（若已有同名则保留先到者，避免后扫文件覆盖），限定名总是保存
        if (!found.has(name)) found.set(name, entry);
        if (currentClass) found.set(`${currentClass}::${name}`, entry);
        docLines = [];
    };

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();

        // 类/结构体声明（推断当前类上下文，碰到顶层 function 保留）
        const classDecl = trimmed.match(/^(?:public\s+)?(class|struct|interface|enum)\s+([A-Za-z_]\w*)/);
        if (classDecl) {
            currentClass = classDecl[2];
            docLines = [];
            inDoc = false;
            continue;
        }

        if (inDoc) {
            docLines.push(line);
            if (trimmed.includes('*/')) {
                inDoc = false;
            }
            continue;
        }

        if (trimmed.startsWith('/**')) {
            docLines = [line];
            inDoc = !trimmed.includes('*/');
            if (!inDoc) {
                // 单行 /** ... */，等待下一行的函数声明
            }
            continue;
        }

        // 函数声明行（含可见性/静态修饰符），前面必须已有 docblock
        const funcLine = trimmed.match(/^(?:(?:public|protected|private|static|extern)\s+)*function\s+[A-Za-z_]\w*\s*\(/);
        if (funcLine && docLines.length > 0) {
            flush(trimmed, i);
            continue;
        }

        // 非注释、非函数行：清掉挂起的 docblock（避免误关联）
        if (trimmed && !trimmed.startsWith('*') && !trimmed.startsWith('//') && !trimmed.startsWith('#')) {
            docLines = [];
        }
    }

    return found;
}

/** 索引单个文件内容（uri 用于内存文档，file 用于标注来源） */
export function indexDocument(uri: string, text: string): void {
    const hash = simpleHash(text);
    if (indexedFiles.get(uri) === hash) return;
    indexedFiles.delete(uri);
    // 移除该文件此前贡献的条目（按 file 字段精确匹配）
    for (const [key, doc] of docIndex) {
        if (doc.file === uri) docIndex.delete(key);
    }
    const found = parseDocumentDocs(text, uri);
    for (const [key, doc] of found) {
        if (!docIndex.has(key)) docIndex.set(key, doc);
    }
    indexedFiles.set(uri, hash);
}

function walkDir(dir: string, exts: string[], files: string[], depth: number): void {
    if (depth > 6) return;
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return;
    }
    for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
            // 跳过常见的非源码目录
            if (/^(node_modules|vendor|\.git|civetweb|include|src)$/.test(e.name)) continue;
            walkDir(full, exts, files, depth + 1);
        } else if (e.isFile() && exts.some(ext => e.name.endsWith(ext))) {
            files.push(full);
        }
    }
}

/** 扫描目录，索引其中所有 .tp 文件 */
export function indexDirectory(dir: string, label?: string): number {
    if (!dir) return 0;
    let count = 0;
    try {
        if (!fs.existsSync(dir)) return 0;
    } catch {
        return 0;
    }
    const files: string[] = [];
    walkDir(dir, ['.tp'], files, 0);
    for (const file of files) {
        try {
            const text = fs.readFileSync(file, 'utf8');
            const uri = 'file://' + file.replace(/\\/g, '/');
            const found = parseDocumentDocs(text, label ? label + '/' + path.basename(file) : file);
            for (const [key, doc] of found) {
                if (!docIndex.has(key)) docIndex.set(key, doc);
            }
            count++;
        } catch {
            // 单个文件读失败不影响整体索引
        }
    }
    return count;
}

/** 查询自定义符号文档 */
export function getCustomDoc(symbol: string): CustomDoc | undefined {
    return docIndex.get(symbol);
}

/** 清空索引（配置/工作区变化时重建） */
export function clearCustomDocs(): void {
    docIndex.clear();
    indexedFiles.clear();
}

/** 当前索引条目数（调试/测试用） */
export function customDocCount(): number {
    return docIndex.size;
}
