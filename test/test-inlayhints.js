'use strict';

// 真实启动语言服务器，验证类型推导提示格式：变量:类型 = [value]
// Run: node test/test-inlayhints.js

const { fork } = require('child_process');
const path = require('path');
const rpc = require('vscode-jsonrpc/node');

let passed = 0;
let failed = 0;
function assert(condition, name, detail) {
    if (condition) { passed++; console.log(`  PASS: ${name}`); }
    else { failed++; console.log(`  FAIL: ${name} — ${detail || ''}`); }
}

const URI = 'file:///inlay-format-test.tp';
const LINES = [
    'function main(): void {',
    '    $x = 42;',
    '    const N = 7;',
    '    for ($i = 0; $i < 3; $i++) { }',
    '}'
];

// 18.与C互操作合法样例：extern/预处理/#[export]/指针 —— 不应产生 error 诊断
const C_URI = 'file:///c-interop-test.tp';
const C_LINES = [
    '#include <stdio.h>',
    '#flag -lm',
    '',
    'extern fn C_sqrt(f64 $x): f64;',
    'extern fn C_printf(voidptr $fmt, ...): int;',
    '',
    '#[export("tphp_demo")]',
    'function add(int $a, int $b): int',
    '{',
    '    return $a + $b;',
    '}',
    '',
    'function main(): void',
    '{',
    '    println(C_sqrt(16.0));',
    '    C_printf(cStr("%d\\n"), 42);',
    '}'
];

async function main() {
    const child = fork(path.join(__dirname, '..', 'server', 'out', 'server.js'), ['--node-ipc'], {
        stdio: ['pipe', 'pipe', 'pipe', 'ipc']
    });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk.toString(); });
    const connection = rpc.createMessageConnection(
        new rpc.IPCMessageReader(child),
        new rpc.IPCMessageWriter(child)
    );
    connection.listen();

    // 防御：server 异常退出/挂起时不要卡住测试进程
    const timer = setTimeout(() => {
        console.error('LSP 测试超时：server 未在 15 秒内响应');
        child.kill();
        process.exit(1);
    }, 15000);

    try {
        await connection.sendRequest('initialize', {
            processId: process.pid,
            rootUri: null,
            capabilities: { textDocument: { inlayHint: {} } },
            workspaceFolders: null
        });
        connection.sendNotification('initialized', {});
        connection.sendNotification('textDocument/didOpen', {
            textDocument: { uri: URI, languageId: 'tinyphp', version: 1, text: LINES.join('\n') }
        });

        const hints = await connection.sendRequest('textDocument/inlayHint', {
            textDocument: { uri: URI },
            range: { start: { line: 0, character: 0 }, end: { line: LINES.length, character: 0 } }
        }) || [];

        const typeHints = hints.filter(h => typeof h.label === 'string' && /^:[A-Za-z]/.test(h.label));
        const oldStyle = hints.filter(h => typeof h.label === 'string' && /^[A-Za-z][A-Za-z0-9_]*\s$/.test(h.label));

        console.log('\n[1] 类型提示格式');
        assert(typeHints.length >= 3, '局部变量/常量/循环变量均产生 :类型 提示',
            JSON.stringify(hints.map(h => ({ label: h.label, pos: h.position }))));
        assert(oldStyle.length === 0, '不存在旧的「类型 」前置格式',
            JSON.stringify(oldStyle.map(h => h.label)));
        for (const h of typeHints) {
            const line = LINES[h.position.line];
            assert(!!line, `提示位于有效行 ${h.position.line}`, JSON.stringify(h.position));
            // 提示应插在变量名末尾（下一字符是空格或等号），而不是变量之前
            const before = line.slice(0, h.position.character);
            const after = line.slice(h.position.character);
            assert(/[A-Za-z0-9_]$/.test(before) && /^\s*=/.test(after),
                `提示插在变量名后：${line.trim()}`,
                `before=${JSON.stringify(before)} after=${JSON.stringify(after)} label=${h.label}`);
        }

        console.log('\n[2] 具体位置校验');
        const xHint = typeHints.find(h => h.position.line === 1);
        assert(xHint && xHint.position.character === 6, '$x 提示在变量末尾（col 6）',
            JSON.stringify(xHint));
        assert(xHint && /^:(int|i32)$/.test(xHint.label), '$x 推导为 :int', JSON.stringify(xHint));
        const nHint = typeHints.find(h => h.position.line === 2);
        assert(nHint && nHint.position.character === 11, 'N 提示在常量名末尾（col 11）',
            JSON.stringify(nHint));
        const iHint = typeHints.find(h => h.position.line === 3);
        assert(iHint && iHint.position.character === 11, '$i 提示在循环变量末尾（col 11）',
            JSON.stringify(iHint));

        console.log('\n[3] C 互操作样例无误报诊断（18.与C互操作）');
        let cDiagsResolve;
        const cDiagsPromise = new Promise(resolve => { cDiagsResolve = resolve; });
        connection.onNotification('textDocument/publishDiagnostics', p => {
            if (p.uri === C_URI) cDiagsResolve(p.diagnostics || []);
        });
        connection.sendNotification('textDocument/didOpen', {
            textDocument: { uri: C_URI, languageId: 'tinyphp', version: 1, text: C_LINES.join('\n') }
        });
        const cDiags = await Promise.race([
            cDiagsPromise,
            new Promise(resolve => setTimeout(() => resolve(null), 5000))
        ]);
        assert(Array.isArray(cDiags), '收到 C 互操作样例的诊断', 'publishDiagnostics 未到达（超时）');
        const errors = (cDiags || []).filter(d => d.severity === 1);
        assert(errors.length === 0, '合法 C 互操作样例 0 error',
            JSON.stringify(errors.map(d => `${d.range.start.line + 1}: ${d.message}`)));

        console.log('\n[4] semantic tokens（函数名/类型主题色依赖语义高亮）');
        // C_LINES: extern fn C_qsort( ... ) / function cmpInt(...) / function main / voidptr / cfun
        const sem = await connection.sendRequest('textDocument/semanticTokens/full', {
            textDocument: { uri: C_URI }
        });
        assert(sem && Array.isArray(sem.data) && sem.data.length > 0, '返回 semantic tokens 数据');
        // 重建 (line, startChar, length, typeIdx) 以校验关键 token
        const legend = ['function', 'type', 'property', 'variable'];
        const toks = [];
        let ln = 0, ch = 0;
        for (let k = 0; k < sem.data.length; k += 5) {
            ln += sem.data[k];
            ch = sem.data[k] === 0 ? ch + sem.data[k + 1] : sem.data[k + 1];
            toks.push({ line: ln, start: ch, length: sem.data[k + 2], type: legend[sem.data[k + 3]] });
        }
        const lineOf = idx => C_LINES[idx];
        const fnNames = toks.filter(t => t.type === 'function').map(t => lineOf(t.line).slice(t.start, t.start + t.length));
        assert(fnNames.includes('C_sqrt') && fnNames.includes('add') && fnNames.includes('main') && fnNames.includes('C_printf'),
            '函数声明/调用名得到 semantic function token', JSON.stringify(fnNames));
        assert(!fnNames.includes('export'), '#[export] 注解词不被当作函数调用', JSON.stringify(fnNames));
        const typeNames = toks.filter(t => t.type === 'type').map(t => lineOf(t.line).slice(t.start, t.start + t.length));
        assert(typeNames.includes('voidptr') && typeNames.includes('int') && typeNames.includes('f64'),
            '类型得到 semantic type token', JSON.stringify(typeNames));
        const vars = toks.filter(t => t.type === 'variable').map(t => lineOf(t.line).slice(t.start, t.start + t.length));
        assert(vars.includes('$x') && vars.includes('$fmt') && vars.includes('$a'),
            '变量得到 semantic variable token', JSON.stringify(vars.slice(0, 6)));

        console.log('\n[5] fn 类型回调调用不误报参数类型（18.与C互操作 §3）');
        const CB_URI = 'file:///fn-callback-test.tp';
        const CB_LINES = [
            'function eachChunk(string $path, int $chunkSize, fn([u8], int): bool $fn): !void {',
            '    $buf:u8[];',
            '    $n = C_fread(&$buf[0], 1, $chunkSize, $f);',
            '    if (!$fn($buf, $n)) {',
            '        break;',
            '    }',
            '}'
        ];
        let cbDiagsResolve;
        const cbDiagsPromise = new Promise(resolve => { cbDiagsResolve = resolve; });
        connection.onNotification('textDocument/publishDiagnostics', p => {
            if (p.uri === CB_URI) cbDiagsResolve(p.diagnostics || []);
        });
        connection.sendNotification('textDocument/didOpen', {
            textDocument: { uri: CB_URI, languageId: 'tinyphp', version: 1, text: CB_LINES.join('\n') }
        });
        const cbDiags = await Promise.race([
            cbDiagsPromise,
            new Promise(resolve => setTimeout(() => resolve(null), 3000))
        ]);
        const cbErrors = (cbDiags || []).filter(d => d.severity === 1);
        assert(cbErrors.length === 0, 'fn 类型回调 $fn($buf, $n) 不产生"参数缺少类型"误报',
            JSON.stringify((cbErrors || []).map(d => `line ${d.range.start.line + 1}: ${d.message}`)));
    } finally {
        clearTimeout(timer);
        connection.dispose();
        child.kill();
    }
}

main().then(() => {
    console.log(`\n${'='.repeat(50)}`);
    console.log(`Results: ${passed} passed, ${failed} failed`);
    console.log(`${'='.repeat(50)}`);
    process.exit(failed > 0 ? 1 : 0);
}).catch(err => {
    console.error('LSP 测试异常:', err);
    process.exit(1);
});
