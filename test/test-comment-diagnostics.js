'use strict';
// 端到端：跨行 docblock 内的 ** 加粗语法不应触发"规范外 ** 运算符"诊断
const { fork } = require('child_process');
const path = require('path');
const rpc = require('vscode-jsonrpc/node');

const URI = 'file:///docblock-comment-test.tp';
const LINES = [
    '/**',
    ' * 路径是否可写（本进程能否以写模式打开）',
    ' * @param string $path 路径',
    ' * @return bool',
    ' *',
    ' * 探测实现：存在性 + fopen("ab")——不用 access(W_OK)：',
    ' * **Windows** 的 access 不检查只读属性；fopen 对只读文件/无权限文件的行为两平台都会失败，语义一致。',
    ' * 注意按 **文件** **语义** 判定（目录返回 false），且不写入任何内容。',
    ' */',
    'function iswritable(string $path): bool {',
    '    if (**invalid**) { return false; }', // 代码里的 ** 仍应报错
    '    return true;',
    '}'
];

async function main() {
    const child = fork(path.join(__dirname, '..', 'server', 'out', 'server.js'), ['--node-ipc'], {
        stdio: ['pipe', 'pipe', 'pipe', 'ipc']
    });
    const connection = rpc.createMessageConnection(
        new rpc.IPCMessageReader(child), new rpc.IPCMessageWriter(child)
    );
    connection.listen();
    let passed = 0, failed = 0;
    const ok = (c, n, d) => { if (c) { passed++; console.log('  PASS: ' + n); } else { failed++; console.log('  FAIL: ' + n + ' — ' + (d || '')); } };

    try {
        await connection.sendRequest('initialize', {
            processId: process.pid, rootUri: null,
            capabilities: { textDocument: { publishDiagnostics: {} } }, workspaceFolders: null
        });
        connection.sendNotification('initialized', {});
        let resolve;
        const got = new Promise(r => { resolve = r; });
        connection.onNotification('textDocument/publishDiagnostics', p => {
            if (p.uri === URI) resolve(p.diagnostics || []);
        });
        connection.sendNotification('textDocument/didOpen', {
            textDocument: { uri: URI, languageId: 'tinyphp', version: 1, text: LINES.join('\n') }
        });
        const diags = await Promise.race([got, new Promise(r => setTimeout(() => r(null), 3000))]);
        const inComment = (diags || []).filter(d => d.range.start.line >= 0 && d.range.start.line <= 8);
        const inCode = (diags || []).filter(d => d.range.start.line >= 10);
        ok(inComment.length === 0, '跨行 docblock 内的 ** 加粗不触发诊断',
            JSON.stringify(inComment.map(d => `line ${d.range.start.line + 1}: ${d.message}`)));
        ok(inCode.some(d => d.message.includes('**') || d.message.includes('运算符')),
            '代码里的 ** 仍被正常诊断', JSON.stringify(inCode.map(d => d.message)));
        console.log('\nResults: ' + passed + ' passed, ' + failed + ' failed');
    } finally { child.kill(); }
    if (failed) process.exit(1);
}
main().catch(e => { console.error(e); process.exit(1); });
