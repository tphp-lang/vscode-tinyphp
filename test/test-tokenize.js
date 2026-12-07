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

    console.log('\n[5] 匿名函数作为调用实参（18.与C互操作 cfun 回调场景）');
    const anonLines = [
        '    C_qsort(&$arr[0], 3, 4, function (voidptr $a, voidptr $b): int {',
        '        return $x - $y;',
        '    });'
    ];
    let anonStack = vscodeTextmate.INITIAL;
    let anonResults = [];
    for (const l of anonLines) {
        const rr = tokenizeLine(grammar, l, anonStack);
        anonStack = rr.ruleStack;
        anonResults.push(rr);
    }
    const fnKw = anonResults[0].tokens.find(t => anonLines[0].slice(t.startIndex, t.endIndex) === 'function');
    assert(fnKw && fnKw.scopes.includes('storage.type.function.tinyphp'),
        '匿名 function 是函数类型关键字，不被误当调用名', JSON.stringify(fnKw && fnKw.scopes));
    const retTok = anonResults[1].tokens.find(t => anonLines[1].slice(t.startIndex, t.endIndex) === 'return');
    assert(retTok && retTok.scopes.includes('keyword.control.tinyphp'),
        '匿名函数体内 return 有关键字色（不被 function-call 块吞掉）', JSON.stringify(retTok && retTok.scopes));

    console.log('\n[6] 常量高亮（07.常量 / 12.类）');
    r = tokenizeLine(grammar, '    public LEGS = 4;', stack);
    stack = r.ruleStack;
    assert(hasScope(r, 11, 'constant.other'), '无类型类常量 LEGS 有 constant 色', JSON.stringify(scopesAt(r, 11)));
    r = tokenizeLine(grammar, '    public string const NAME = "动物";', stack);
    stack = r.ruleStack;
    assert(hasScope(r, 24, 'constant.other'), '带类型 const 的类常量 NAME 有 constant 色', JSON.stringify(scopesAt(r, 23)));
    r = tokenizeLine(grammar, '        return static::LEGS;', stack);
    stack = r.ruleStack;
    assert(hasScope(r, 23, 'constant.other'), 'static::LEGS 访问处有 constant 色', JSON.stringify(scopesAt(r, 20)));
    r = tokenizeLine(grammar, '        println(Color::Red);', stack);
    stack = r.ruleStack;
    assert(!hasScope(r, 18, 'constant.other'), 'enum case Red（含小写）不误染全大写常量色');

    console.log('\n[7] 调用块内的类名与 new（12.类）');
    r = tokenizeLine(grammar, '    println(Animal::legs());', stack);
    stack = r.ruleStack;
    assert(hasScope(r, 13, 'entity.name.type'), '调用块内 Animal 类名有类型色', JSON.stringify(scopesAt(r, 13)));
    r = tokenizeLine(grammar, '    println((new Bird())->legsOf());', stack);
    stack = r.ruleStack;
    assert(hasScope(r, 17, 'entity.name.type'), 'new 后类名 Bird 有类型色', JSON.stringify(scopesAt(r, 17)));
    assert(!hasScope(r, 17, 'entity.name.function'), '构造调用 Bird 不染函数色', JSON.stringify(scopesAt(r, 17)));
    const newTok = r.tokens.find(t => 'new' === '    println((new Bird())->legsOf());'.slice(t.startIndex, t.endIndex));
    assert(newTok && newTok.scopes.some(s => s.includes('storage.type') || s.includes('keyword')),
        'new 有关键字色', JSON.stringify(newTok && newTok.scopes));

    console.log('\n[8] weak<T> 弱引用（14.可空类型 §weak）');
    r = tokenizeLine(grammar, '    $v:weak<Node> = $a; // 弱观察', stack);
    stack = r.ruleStack;
    const weakWhole = r.tokens.find(t => 'weak<Node>' === '    $v:weak<Node> = $a; // 弱观察'.slice(t.startIndex, t.endIndex));
    assert(!!weakWhole && weakWhole.scopes.includes('entity.name.type.class.php'),
        '声明类型 weak<Node> 整体有类型色', JSON.stringify(weakWhole && weakWhole.scopes));
    r = tokenizeLine(grammar, '    public weak<Node> $other = null;', stack);
    stack = r.ruleStack;
    assert(r.tokens.some(t => 'weak<Node>' === '    public weak<Node> $other = null;'.slice(t.startIndex, t.endIndex)),
        '类属性 weak<Node> 类型可匹配');
    assert(hasScope(r, 25, 'variable.other.property'), 'weak 属性名 $other 有变量色', JSON.stringify(scopesAt(r, 25)));
    r = tokenizeLine(grammar, 'function deadObserver(): weak<Node>', stack);
    stack = r.ruleStack;
    assert(r.tokens.some(t => 'weak<Node>' === 'function deadObserver(): weak<Node>'.slice(t.startIndex, t.endIndex)),
        '返回类型 weak<Node> 可匹配');

    console.log('\n[9] use 导入分色：前缀恒命名空间色，末段按类型（10.命名空间 §导入）');
    r = tokenizeLine(grammar, 'use function Mylib\\hello;', stack);
    stack = r.ruleStack;
    const helloTok = r.tokens.find(t => 'add' !== '' && 'Mylib\\hello'.split('\\').pop() === 'use function Mylib\\hello;'.slice(t.startIndex, t.endIndex));
    assert(!!helloTok && helloTok.scopes.includes('entity.name.function.tinyphp'),
        'use function 末段是函数色', JSON.stringify(helloTok && helloTok.scopes));
    const mathTok = r.tokens.find(t => 'Mylib\\' === 'use function Mylib\\hello;'.slice(t.startIndex, t.endIndex));
    assert(!!mathTok && mathTok.scopes.includes('entity.name.type.namespace.tinyphp'),
        '命名空间前缀恒为 namespace 色（不随 function 变）', JSON.stringify(mathTok && mathTok.scopes));
    r = tokenizeLine(grammar, 'use const geo\\PI as GEO_PI;', stack);
    stack = r.ruleStack;
    assert(r.tokens.some(t => 'PI' === 'use const geo\\PI as GEO_PI;'.slice(t.startIndex, t.endIndex) && t.scopes.includes('constant.other.tinyphp')),
        'use const 末段是常量色');
    assert(r.tokens.some(t => 'GEO_PI' === 'use const geo\\PI as GEO_PI;'.slice(t.startIndex, t.endIndex) && t.scopes.includes('constant.other.tinyphp') && !t.scopes.includes('keyword.control.import')),
        '别名 GEO_PI 纯常量色（无 import scope 叠加）');
    r = tokenizeLine(grammar, 'use App\\Calculator;', stack);
    stack = r.ruleStack;
    const clsTok = r.tokens.find(t => 'Calculator' === 'use App\\Calculator;'.slice(t.startIndex, t.endIndex));
    assert(!!clsTok && clsTok.scopes.includes('entity.name.type.class.php'),
        '类导入末段是类型色', JSON.stringify(clsTok && clsTok.scopes));
    r = tokenizeLine(grammar, 'use function math\\{addAll as total};', stack);
    stack = r.ruleStack;
    assert(r.tokens.some(t => 'total' === 'use function math\\{addAll as total};'.slice(t.startIndex, t.endIndex) && t.scopes.includes('entity.name.function.tinyphp')),
        '分组函数导入成员是函数色');
    r = tokenizeLine(grammar, 'use const math\\{PI};', stack);
    stack = r.ruleStack;
    assert(r.tokens.some(t => 'PI' === 'use const math\\{PI};'.slice(t.startIndex, t.endIndex) && t.scopes.includes('constant.other.tinyphp')),
        '分组常量导入成员是常量色');

    console.log('\n[10] 数字分隔符与进制（05.基本类型）');
    r = tokenizeLine(grammar, '    println(1_000);', stack);
    stack = r.ruleStack;
    assert(hasScope(r, 13, 'constant.numeric'), '1_000 整体数字色', JSON.stringify(scopesAt(r, 13)));
    r = tokenizeLine(grammar, '    println(0xFF_FF);', stack);
    stack = r.ruleStack;
    const hexTok = r.tokens.find(t => '0xFF_FF' === '    println(0xFF_FF);'.slice(t.startIndex, t.endIndex));
    assert(!!hexTok && hexTok.scopes.includes('constant.numeric.integer.tinyphp'),
        '0xFF_FF 十六进制含分隔符整体数字色', JSON.stringify(hexTok && hexTok.scopes));
    r = tokenizeLine(grammar, '    println(0b10110);', stack);
    stack = r.ruleStack;
    assert(hasScope(r, 13, 'constant.numeric'), '0b10110 二进制数字色', JSON.stringify(scopesAt(r, 13)));
    r = tokenizeLine(grammar, '    println(1_000.5);', stack);
    stack = r.ruleStack;
    assert(hasScope(r, 13, 'constant.numeric.float'), '1_000.5 浮点数字色', JSON.stringify(scopesAt(r, 13)));
    r = tokenizeLine(grammar, '    println(3.141_59);', stack);
    stack = r.ruleStack;
    assert(hasScope(r, 13, 'constant.numeric.float'), '3.141_59 小数分隔符浮点色', JSON.stringify(scopesAt(r, 13)));

    console.log(`\n${'='.repeat(50)}`);
    console.log(`Results: ${passed} passed, ${failed} failed`);
    console.log(`${'='.repeat(50)}`);
    process.exit(failed > 0 ? 1 : 0);
}

main().catch(e => { console.error('tokenize 测试异常:', e); process.exit(1); });
