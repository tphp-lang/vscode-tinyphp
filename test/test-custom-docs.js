'use strict';
const d = require('../server/out/custom-docs.js');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

let passed = 0, failed = 0;
function ok(cond, name, detail) {
    if (cond) { passed++; console.log('  PASS: ' + name); }
    else { failed++; console.log('  FAIL: ' + name + ' — ' + (detail || '')); }
}

console.log('\n[1] docblock 解析');
const text = [
    'namespace Os;',
    '',
    '/**',
    ' * 文件路径对象',
    ' */',
    'class File {',
    '    /** 文件路径 */',
    '    public string $path;',
    '',
    '    /**',
    '     * 分块读取文件：对每块调用回调',
    '     * @param int $chunkSize 每块字节数（必须 > 0）',
    '     * @param fn(u8[], int): bool $fn 回调；返回 false 提前停止',
    '     * @return !void 失败抛出异常',
    '     */',
    '    public function eachChunk(int $chunkSize, fn(u8[], int): bool $fn): !void {',
    '    }',
    '}'
].join('\n');
const found = d.parseDocumentDocs(text, 'File.tp');
ok(found.has('eachChunk'), '短名 eachChunk 被索引', [...found.keys()].join(','));
ok(found.has('File::eachChunk'), '限定名 File::eachChunk 被索引', [...found.keys()].join(','));
const doc = found.get('eachChunk');
ok(doc && doc.markdown.includes('分块读取文件'), 'docblock 正文保留');
ok(doc && doc.markdown.includes('### eachChunk('), '签名置顶（### 格式，与内置函数一致）');
ok(doc && doc.markdown.includes('**参数:**'), '参数区块与内置函数格式一致');
ok(doc && doc.markdown.includes('- `$chunkSize` — int 每块字节数'), '@param 转列表且变量高亮');
ok(doc && doc.markdown.includes('**返回值:** `!void`'), '@return 转返回值区块');

console.log('\n[2] 无 docblock 不索引');
const noDoc = d.parseDocumentDocs('function bare(int $x): void { }', 'bare.tp');
ok(noDoc.size === 0, '无 docblock 的函数不产生条目', [...noDoc.keys()].join(','));

console.log('\n[3] 编译器 lib 目录扫描（真实 TinyPHP/lib）');
const libDir = 'C:/project/tphp/TinyPHP/lib';
if (fs.existsSync(libDir)) {
    d.clearCustomDocs();
    const count = d.indexDirectory(libDir, '编译器标准库');
    ok(count > 0, '扫描到 lib 下的 .tp 文件', String(count));
    const each = d.getCustomDoc('eachChunk');
    ok(!!each && each.markdown.includes('分块') && each.markdown.includes('**参数:**'), 'lib 里 File::eachChunk 的注解可查',
        each ? each.markdown.slice(0, 80) : '未找到');
    const readDoc = d.getCustomDoc('readFile');
    ok(!!readDoc, 'lib 里其他函数注解也被索引', 'readFile 未找到');
} else {
    console.log('  SKIP: 编译器 lib 目录不存在');
}

console.log('\nResults: ' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exit(1);
