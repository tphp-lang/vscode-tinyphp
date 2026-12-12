'use strict';
// 端到端：启动 LSP，配置 compilerPath 指向 TinyPHP，hover 库函数应返回 docblock
const { fork } = require('child_process');
const path = require('path');
const rpc = require('vscode-jsonrpc/node');

const URI = 'file:///hover-doc-test.tp';
const LINES = [
    'function main(): void {',
    '    $f = new File("x");',
    '    $f->eachChunk(1024, fn($buf, $n): bool => true);',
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
        connection.onRequest('client/registerCapability', () => null);
        connection.onRequest('workspace/configuration', () => [{
            diagnostics: { enable: true }, completion: { enable: true }, hover: { enable: true },
            signatureHelp: { enable: true },
            inlayHints: { enable: true, showParameterTypes: true, showConstantTypes: true },
            compilerPath: 'C:/project/tphp/TinyPHP'
        }]);
        await connection.sendRequest('initialize', {
            processId: process.pid, rootUri: null,
            capabilities: {
                textDocument: { hover: {}, publishDiagnostics: {} },
                workspace: { configuration: true, workspaceFolders: true }
            },
            workspaceFolders: null
        });
        connection.sendNotification('initialized', {});
        connection.sendNotification('workspace/didChangeConfiguration', { settings: { tinyphp: { compilerPath: 'C:/project/tphp/TinyPHP' } } });
        await new Promise(r => setTimeout(r, 800));
        connection.sendNotification('textDocument/didOpen', {
            textDocument: { uri: URI, languageId: 'tinyphp', version: 1, text: LINES.join('\n') }
        });
        await new Promise(r => setTimeout(r, 300));
        // hover eachChunk（行 2，字符 11 左右）
        const hover = await connection.sendRequest('textDocument/hover', {
            textDocument: { uri: URI }, position: { line: 2, character: 12 }
        });
        const value = hover && hover.contents && hover.contents.value || '';
        ok(!!hover, 'hover 返回结果', JSON.stringify(hover));
        ok(value.includes('分块') || value.includes('eachChunk'), 'hover 显示库函数 docblock/签名', value.slice(0, 200));
        console.log('\nResults: ' + passed + ' passed, ' + failed + ' failed');
    } finally {
        child.kill();
    }
    if (failed) process.exit(1);
}
main().catch(e => { console.error(e); process.exit(1); });
