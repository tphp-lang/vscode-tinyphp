'use strict';

// 真实 tokenize 验证：用 vscode-textmate 加载语法，断言字符串插值等关键结构的 scope 输出。
// Run: node test/test-tokenize.js

const vscodeTextmate = require('vscode-textmate');
const oniguruma = require('vscode-oniguruma');
const fs = require('fs');
const path = require('path');

let passed = 0;
let failed = 0;
function assert(condition, name, detail) {
    if (condition) { passed++; console.log(`  PASS: ${name}`); }
    else { failed++; console.log(`  FAIL: ${name} — ${detail || ''}`); }
}

function tokenizeLine(grammar, line, ruleStack) {
    const r = grammar.tokenizeLine(line, ruleStack);
    return { tokens: r.tokens, ruleStack: r.ruleStack };
}

function scopesAt(result, index) {
    const t = result.tokens.find(t => t.startIndex <= index && index < t.endIndex);
    return t ? t.scopes : [];
}

// TextMate 主题按 scope 前缀匹配，这里同样用前缀比较（variable.other.php 命中 variable.other.php.tinyphp）
function hasScope(result, index, prefix) {
    return scopesAt(result, index).some(s => s === prefix || s.startsWith(prefix + '.'));
}

async function main() {
    await oniguruma.loadWASM(fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm')).buffer);
    const reg = new vscodeTextmate.Registry({
        onigLib: Promise.resolve({
            createOnigScanner: sources => new oniguruma.OnigScanner(sources),
            createOnigString: s => new oniguruma.OnigString(s)
        }),
        loadGrammar: async scopeName => {
            const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'syntaxes', 'tinyphp.tmLanguage.json'), 'utf8'));
            return scopeName === raw.scopeName ? raw : null;
        }
    });
    const grammar = await reg.loadGrammar('source.tinyphp');
    if (!grammar) { console.error('grammar 加载失败'); process.exit(1); }

    console.log('\n[1] 双引号字符串插值（06.字符串 §插值）');
    let stack = vscodeTextmate.INITIAL;
    let r = tokenizeLine(grammar, 'println("Hello, $name");', stack);
    stack = r.ruleStack;
    assert(hasScope(r, 16, 'variable.other.php'), '简单插值 $name 有变量 scope', JSON.stringify(scopesAt(r, 16)));

    r = tokenizeLine(grammar, 'println("Hello, {$arr[0]}");', stack);
    stack = r.ruleStack;
    const lbrace = lineIndex => scopesAt(r, lineIndex);
    assert(hasScope(r, 16, 'keyword.operator.interpolation'),
        '插值符 { 使用 keyword.operator 主题必配色的 scope', JSON.stringify(scopesAt(r, 16)));
    assert(!scopesAt(r, 16).some(x => x.includes('punctuation.definition.interpolation')),
        '不再使用主题无配色的 punctuation.definition.interpolation scope', JSON.stringify(scopesAt(r, 16)));
    assert(hasScope(r, 17, 'variable.other.php'), '花括号内 $arr 有变量 scope', JSON.stringify(scopesAt(r, 17)));
    assert(hasScope(r, 22, 'constant.numeric'), '花括号内下标 0 有数字 scope', JSON.stringify(scopesAt(r, 22)));
    assert(hasScope(r, 24, 'keyword.operator.interpolation'), '插值符 } 使用 keyword.operator scope', JSON.stringify(scopesAt(r, 24)));

    r = tokenizeLine(grammar, 'println("{$this->name}");', stack);
    stack = r.ruleStack;
    assert(hasScope(r, 10, 'variable.language.this'), '$this 有语言变量 scope', JSON.stringify(scopesAt(r, 10)));
    assert(hasScope(r, 15, 'keyword.operator.member'), '-> 有成员运算符 scope', JSON.stringify(scopesAt(r, 15)));
    assert(hasScope(r, 17, 'variable.other.property'), '插值内 ->name 的 name 有属性 scope', JSON.stringify(scopesAt(r, 17)));

    r = tokenizeLine(grammar, 'println("x = {$a + $b}");', stack);
    stack = r.ruleStack;
    assert(hasScope(r, 17, 'keyword.operator'), '插值表达式运算符 + 有 scope', JSON.stringify(scopesAt(r, 17)));

    console.log('\n[1.5] 裸花括号不是插值（JSON 等场景，06.字符串 §插值）');
    // JSON 字符串里的 { 后面不是 $，不得被当作插值符染色
    const jsonLine = '$s:string = "{\\"id\\":\\"o1\\",\\"mid\\":7}";';
    r = tokenizeLine(grammar, jsonLine, stack);
    stack = r.ruleStack;
    assert(!r.tokens.some(t => t.scopes.some(x => x.includes('keyword.operator.interpolation'))),
        'JSON 裸 {..} 不被当作插值符染色', JSON.stringify(r.tokens.map(t => t.scopes.filter(x => x.includes('interpolation')))));
    assert(!r.tokens.some(t => t.scopes.includes('meta.interpolation.braced.tinyphp')),
        'JSON 裸 {..} 不开启插值块');
    assert(r.tokens.some(t => t.scopes.includes('string.quoted.double.tinyphp')),
        'JSON 字符串整体仍是字符串 scope');

    console.log('\n[2] 转义与单引号');
    r = tokenizeLine(grammar, 'println("JSON: \\{");', stack);
    stack = r.ruleStack;
    assert(hasScope(r, 15, 'constant.character.escape'), '\\{ 转义有 escape scope', JSON.stringify(scopesAt(r, 15)));
    assert(!r.tokens.some(t => t.scopes.includes('meta.interpolation.braced.tinyphp')), '转义 \\{ 不开启插值');

    r = tokenizeLine(grammar, "println('Hello, $name');", stack);
    stack = r.ruleStack;
    assert(!r.tokens.some(t => t.scopes.includes('variable.other.php')), '单引号字符串不插值（06.字符串）');

    console.log('\n[3] 普通代码中的成员访问');
    r = tokenizeLine(grammar, '$dog->name->bark();', stack);
    stack = r.ruleStack;
    assert(hasScope(r, 6, 'variable.other.property'), '->name 的 name 有属性 scope', JSON.stringify(scopesAt(r, 6)));

    console.log('\n[4] in / !in 成员判断（09.控制流）');
    r = tokenizeLine(grammar, 'println(6 in $nums);', stack);
    stack = r.ruleStack;
    assert(hasScope(r, 10, 'keyword.control'), 'in 有关键字色 scope（keyword.control）', JSON.stringify(scopesAt(r, 10)));
    r = tokenizeLine(grammar, 'println(6 !in $nums);', stack);
    stack = r.ruleStack;
    assert(hasScope(r, 10, 'keyword.control'), '!in 有关键字色 scope', JSON.stringify(scopesAt(r, 10)));

    console.log(`\n${'='.repeat(50)}`);
    console.log(`Results: ${passed} passed, ${failed} failed`);
    console.log(`${'='.repeat(50)}`);
    process.exit(failed > 0 ? 1 : 0);
}

main().catch(e => { console.error('tokenize 测试异常:', e); process.exit(1); });
