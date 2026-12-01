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
