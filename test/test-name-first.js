'use strict';

// 端到端 name-first / 新内置验证：真实 fork 编译后的 LSP server 进程，
// 并将 LSP 判为合法的 name-first 代码交给 TinyPHP 真实编译器编译交叉验证。
// Run: node test/test-name-first.js

const { fork, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const rpc = require('vscode-jsonrpc/node');

let passed = 0;
let failed = 0;
function assert(condition, name, detail) {
    if (condition) { passed++; console.log(`  PASS: ${name}`); }
    else { failed++; console.log(`  FAIL: ${name} — ${detail || ''}`); }
}

const GOOD_NAME_FIRST = [
    'class Greeter {',
    '    public $name: string = "TinyPHP";',
    '    $title: string = "Hi";',
    '    public const TYPE: string = "dog";',
    '    const MAX: int = 10;',
    '    KIND = "demo";',
    '    timeout = 30;',
    '    public function __construct($name: string = "x") { $this->name = $name; }',
    '    public function run(...$args: int): int { return $args->length(); }',
    '}',
    'timeout2 = 5;',
    'const small_val: int = 3;',
    'function sum($a: int, $b: int = 2, ...$rest: int): int {',
    '    $p = cAlloc(16);',
    '    cFree($p);',
    '    return $a + $b + $rest->length();',
    '}',
    'function takeRef(&$x: int): void { $x = 1; }',
    'function takePtr($p: &int): void { }',
    'function mustPanic(): int { panic("boom"); return 0; }',
    'function main(): void {',
    '    $g = new Greeter("Hi");',
    '    $r = $g->run(1, 2, 3);',
    '    $n = sum(1, 2, 3, 4);',
    '    takeRef($n);',
    '    println(strval($r) + strval($n) + TPHP_VERSION + TPHP_VENDOR + PATH_SEP + TPHP_OS + TPHP_ARCH);',
    '    println(TPHP_ROOT + TPHP_LIB + TPHP_USE + strval(timeout2) + strval(small_val));',
    '}'
].join('\n');

async function main() {
    // [0] TinyPHP 真实编译器交叉验证：LSP 将判为 0 诊断的代码，编译器也必须接受
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tphp-name-first-'));
    const tmpFile = path.join(tmpDir, 'main.tp');
    fs.writeFileSync(tmpFile, GOOD_NAME_FIRST, 'utf8');
    const tphpSrc = path.resolve(__dirname, '..', '..', 'TinyPHP', 'main.php');
    const phpBin = process.env.PHP_BIN || 'php';
    if (fs.existsSync(tphpSrc)) {
        const r = spawnSync(phpBin, [tphpSrc, 'build', tmpFile, '-o', path.join(tmpDir, 'out.exe')], {
            cwd: tmpDir, encoding: 'utf8', timeout: 120000
        });
        assert(r.status === 0, '交叉验证：TinyPHP 真实编译器编译 name-first 代码通过（退出码 0）',
            `status=${r.status}\n${r.stdout}\n${r.stderr}`);
    }

    const child = fork(path.join(__dirname, '..', 'server', 'out', 'server.js'), ['--node-ipc'], {
        stdio: ['pipe', 'pipe', 'pipe', 'ipc']
    });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk.toString(); });
    const connection = rpc.createMessageConnection(
        new rpc.IPCMessageReader(child), new rpc.IPCMessageWriter(child)
    );
    connection.listen();
    const timer = setTimeout(() => {
        console.error('LSP 测试超时，stderr:', stderr);
        child.kill();
        process.exit(1);
    }, 30000);

    function openAndGetDiags(uri, text) {
        return new Promise(async (resolve) => {
            let latest = null;
            const handler = (p) => {
                if (p.uri === uri) latest = p.diagnostics || [];
            };
            connection.onNotification('textDocument/publishDiagnostics', handler);
            connection.sendNotification('textDocument/didOpen', {
                textDocument: { uri, languageId: 'tinyphp', version: 1, text }
            });
            const start = Date.now();
            const poll = setInterval(() => {
                if ((latest !== null && Date.now() - start > 300) || Date.now() - start > 5000) {
                    clearInterval(poll);
                    resolve(latest || []);
                }
            }, 50);
        });
    }

    try {
        await connection.sendRequest('initialize', {
            processId: process.pid, rootUri: null,
            capabilities: { textDocument: { inlayHint: {} } }, workspaceFolders: null
        });
        connection.sendNotification('initialized', {});

        console.log('\n[1] name-first 正例在真实 LSP 下 0 error / 0 warning');
        const GOOD_URI = 'file:///nf-good.tp';
        const goodDiags = await openAndGetDiags(GOOD_URI, GOOD_NAME_FIRST);
        assert(goodDiags.length === 0, '新式函数/属性/成员常量/小写常量/预定义常量零诊断（含弃用警告）',
            JSON.stringify(goodDiags.map(d => `${d.range.start.line + 1} (${d.severity}): ${d.message}`)));

        console.log('\n[2] 旧式 type-first 参数与编译器行为一致：0 error + 至多 1 条弃用 warning');
        const OLD_URI = 'file:///nf-legacy.tp';
        const oldDiags = await openAndGetDiags(OLD_URI,
            'function legacy(int $a, int $b): int { return $a + $b; }\nfunction main(): void { println(legacy(1, 2)); }\n');
        const oldErr = oldDiags.filter(d => d.severity === 1);
        const oldWarn = oldDiags.filter(d => d.severity === 2);
        assert(oldErr.length === 0, '旧式参数不报 Error（兼容期可编译）', JSON.stringify(oldErr));
        assert(oldWarn.length <= 1, `旧式参数弃用警告至多一条（实际 ${oldWarn.length}）`, JSON.stringify(oldWarn.map(d => d.message)));

        console.log('\n[3] 真错误仍报 Error');
        const BAD_URI = 'file:///nf-bad.tp';
        const badDiags = await openAndGetDiags(BAD_URI, [
            'function f($a: int, $b) { }',
            'function g(&$x: ?int) { }',
            'const X: ?int = null;',
            'while ($x) { }'
        ].join('\n'));
        const badErrs = badDiags.filter(d => d.severity === 1);
        assert(badErrs.some(d => d.message.includes('缺少类型')), '缺类型参数 $b 报 Error', JSON.stringify(badErrs));
        assert(badErrs.some(d => d.message.includes('可空')), '可空引用参数报 Error');
        assert(badErrs.some(d => d.message.includes('常量不允许可空')), '可空常量报 Error');
        assert(badErrs.some(d => d.message.includes('语法规范') || d.message.includes('for')), 'while 报 Error');

        console.log('\n[4] 补全 / 悬停 / 片段对齐新语法');
        const comp = await connection.sendRequest('textDocument/completion', {
            textDocument: { uri: GOOD_URI }, position: { line: 0, character: 0 }
        });
        const items = Array.isArray(comp) ? comp : (comp && comp.items) || [];
        const labels = items.map(i => i.label);
        for (const want of ['panic', 'cAlloc', 'cFree', 'TPHP_VENDOR', 'PATH_SEP', 'TPHP_OS', 'TPHP_ARCH']) {
            assert(labels.includes(want), `补全包含 ${want}`);
        }
        const fnSnip = items.find(i => i.label === 'function' && i.insertText);
        assert(fnSnip && fnSnip.insertText && fnSnip.insertText.includes('\\\\$${2:value}: ${3:int}') ||
            (fnSnip && fnSnip.insertText && fnSnip.insertText.includes('\\$${2:value}: ${3:int}')),
            'LSP 的 function 片段为 name-first 模板', fnSnip && fnSnip.insertText);

        // 悬停：在文件中单独查找 panic 位置
        const hoverLine = GOOD_NAME_FIRST.split('\n').findIndex(l => l.includes('panic("boom")'));
        const hoverCol = GOOD_NAME_FIRST.split('\n')[hoverLine].indexOf('panic') + 1;
        const hover = await connection.sendRequest('textDocument/hover', {
            textDocument: { uri: GOOD_URI }, position: { line: hoverLine, character: hoverCol }
        });
        const hvText = hover && hover.contents && (hover.contents.value || '');
        assert(typeof hvText === 'string' && hvText.includes('panic') && hvText.includes('立即终止'), '悬停 panic 显示准确说明', String(hvText).slice(0, 120));

        console.log('\n[5] 格式化器 name-first 冒号空格');
        const { formatDocument } = require('../server/out/tinyphp-formatter.js');
        const { TextDocument } = require('vscode-languageserver-textdocument');
        const doc = TextDocument.create('file:///fmt.tp', 'tinyphp', 1,
            'function  add($a:int,$b:string):void{\n$x:int=1;\n}');
        const edits = formatDocument(doc, { tabSize: 4, insertSpaces: true });
        const outText = edits.length ? edits[0].newText : doc.getText();
        assert(outText.includes('function add($a: int, $b: string): void {') && outText.includes('$x: int = 1;'),
            '格式化输出 $name: type 与 ): void 空格规范', JSON.stringify(outText));
    } finally {
        clearTimeout(timer);
        connection.dispose();
        child.kill();
        fs.rmSync(tmpDir, { recursive: true, force: true });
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
