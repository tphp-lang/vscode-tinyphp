'use strict';

// 校验规范内写法不触发诊断、规范外写法被拒绝。
// Run: node test/test-diagnostics.js

const fs = require('fs');
const path = require('path');

let passed = 0;
let failed = 0;
function assert(condition, name, detail) {
    if (condition) { passed++; console.log(`  PASS: ${name}`); }
    else { failed++; console.log(`  FAIL: ${name} — ${detail || ''}`); }
}

// 与 server.ts 中 validateTextDocument 的规范检查保持一致
const forbidden = [
    { re: /\b(?:while|do|foreach|switch|try|catch|finally|throw|yield|trait|echo|global|unset|die|exit|list|instanceof|final|abstract|readonly|declare|eval|include|require|call_user_func(?:_array)?|assert|create_function|compact|extract|debug_backtrace|get_defined_vars|func_get_args)\b/, name: 'PHP 关键字/函数' },
    { re: /\$GLOBALS\b|\bClosure::(?:bind|call|fromCallable)\b|__COMPILER_HALT_OFFSET__/, name: 'PHP 超全局/内省' },
    { re: /(?<!\|)\|(?!\||>|=)|(?<!&)\^(?!=)|(?<!<)<<(?!<)|(?<!>)>>(?!>)/, name: '位运算符' },
    { re: /\?\?=?|===|!==|<=>|\*\*|\.=|\?:/, name: '规范外运算符' },
    { re: /<\?(?:php\b|=)|<\?(?!php|=)|\?>/i, name: 'PHP 标签' }
];
const typeErrors = [
    { re: /[!?]\s*[?!](?=[A-Za-z_(])/, name: '前缀组合' },
    { re: /\?\s*void\b|\bvoid\s*\?/, name: '?void' },
    { re: /:\s*\?(?=\s*(?:;|\{|$))/, name: '单独的 ?' },
    { re: /(?<=[:,(=])\s*\?\s+(?=[A-Za-z_(])/, name: '? 后有空格' },
    { re: /\?[A-Za-z_][\w\\]*(?:\[\])*\s*&\s*\$/, name: '引用参数可空' },
    { re: /&\s*\.\.\.\s*\$|\.\.\.\s*[A-Za-z_][\w\\]*\s*&/, name: '引用与可变参数组合' },
    { re: /\d\s*\.\.\.|\$\w+\s*\.\.\./, name: '三个点不是区间' }
];
const untypedParam = /(?:^|,)\s*(\.\.\.)?\s*&?\s*(\$[A-Za-z_]\w*)/;

console.log('\n[1] 规范内写法不应被拒绝');
const validLines = [
    'function main(): void {',
    '    var $hello = "hello";',
    '    $age:int = 18;',
    '    $maybe:?int;',
    '    $scores = [90, 85, 77];',
    '    for ($scores as $score) { println($score); }',
    '    for (0..4 as $i) { println($i); }',
    '    $s = match ($age) { 18 => "yes", else => "no" };',
    '    $found = $scores->get(10) or { 0 };',
    '    $n = 8 |> double() |> add(1);',
    '    println(6 !in $scores);',
    '    $text = (string)$age;',
    '    $result:?string = null;',
    'function swap(int &$a, int &$b): void {',
    '    $dog:?Dog = findDog("旺财");',
    '    print("hello");',
    '    printf("%d", 1);'
];

for (const line of validLines) {
    const hits = forbidden.filter(r => r.re.test(line)).map(r => r.name)
        .concat(typeErrors.filter(r => r.re.test(line)).map(r => r.name));
    assert(hits.length === 0, `合法: ${line.trim()}`, hits.join(','));
}

console.log('\n[2] 规范外写法应被拒绝');
const invalidLines = [
    { line: '<?php', name: 'PHP 开标签' },
    { line: 'while ($x > 0) { }', name: 'while 循环' },
    { line: 'foreach ($arr as $v) { }', name: 'foreach 循环' },
    { line: 'try { f(); } catch (Exception $e) { }', name: 'try/catch' },
    { line: 'echo "x";', name: 'echo' },
    { line: '$x = $a ?? $b;', name: '??' },
    { line: 'if ($a === $b) { }', name: '===' },
    { line: '$x = 2 ** 3;', name: '**' },
    { line: '$x = $a | $b;', name: '位或' },
    { line: '$x = $a ^ $b;', name: '异或' }
];
for (const tc of invalidLines) {
    assert(forbidden.some(r => r.re.test(tc.line)), `拒绝: ${tc.name}`, '没有命中任何诊断规则');
}

console.log('\n[3] 类型前缀边界');
assert(typeErrors[0].re.test('function f(): !?int { }'), '拒绝 !?int');
assert(typeErrors[0].re.test('function f(): ?!int { }'), '拒绝 ?!int');
assert(typeErrors[1].re.test('function f(): ?void { }'), '拒绝 ?void');
assert(typeErrors[2].re.test('function f(): ? { }'), '拒绝单独的 ?');
assert(typeErrors[3].re.test('function f(arg: ? int $x) { }'), '拒绝 "? int"');
assert(!typeErrors[3].re.test('function f(): ?int { }'), '不误报 ?int');
assert(!typeErrors[3].re.test('$s = $a ? $b : $c;'), '不误报三元运算符');

console.log('\n[4] 参数类型必须写明；可变参数/引用参数不被误报');
assert(untypedParam.test('$x'), '未标注类型的 $x 被识别');
assert(!untypedParam.test('int $x'), 'int $x 不误报');
assert(!untypedParam.test('...int $rest'), '...int $rest 是合法可变参数');
assert(untypedParam.test('...$rest'), '...$rest 缺少类型');
assert(!untypedParam.test('int &$x'), 'int &$x 是合法引用参数');
assert(untypedParam.test('&$x'), '&$x 缺少类型');

console.log('\n[5] 常量命名/变量边界');
assert(/^\s*(?:const\s+)?([a-z]\w*)\s*(?::[^=;]+)?=/.test('name = 1;'), '小写常量名被识别');
assert(!/^\s*(?:const\s+)?([a-z]\w*)\s*(?::[^=;]+)?=/.test('$name = 1;'), '变量不按常量处理');
assert(/^\s*(?:var\s+)?(\$[A-Za-z_]\w*)\s*;\s*$/.test('    $x;'), '无类型无值的变量被识别');
assert(!/^\s*(?:var\s+)?(\$[A-Za-z_]\w*)\s*;\s*$/.test('    $x->method();'), '方法调用不误报');

console.log('\n[6] 类/结构体边界（12.类、17.结构体）');
assert(/\bfunction\s+(__construct|__destruct)\s*\([^)]*\)\s*:/.test('public function __construct(): void { }'), '构造/析构函数带返回类型被拒绝');
assert(/\bstruct\s+[A-Za-z_]\w*\s+extends\b/.test('struct Rect extends Base {'), 'struct extends 被拒绝');
assert(/^\s*(?:public|protected|private)\s+(?:[A-Za-z_]\w*\s+)?([a-z]\w*)\s*=/.test('    public name = 1;'), '类常量小写名被拒绝');
assert(!/\bstruct\s+[A-Za-z_]\w*\s+extends\b/.test('struct Rect implements Shape {'), 'struct implements 不误报');

console.log('\n[3] 引用与 null 边界（14.可空类型 / 16.运算符 §引用）');
// 引用参数：声明处 & 合法，可空引用 / 默认值 / 可变参数组合 / 调用处 & / 引用赋值 / as & 非法
assert(!typeErrors[4].re.test('function f(int &$x): void { }'), 'int &$x 合法引用参数不误报');
assert(typeErrors[4].re.test('function bad(?int &$x): void { }'), '拒绝 ?int &$x 可空引用');
assert(typeErrors[4].re.test('function bad(?Point &$p): void { }'), '拒绝 ?Point &$p 可空引用');
assert(!typeErrors[4].re.test('function g(?string $name = null) { }'), '?string $name 不误报');
assert(typeErrors[5].re.test('function bad3(int &...$xs): void { }'), '拒绝 int &...$xs');
assert(typeErrors[5].re.test('function bad4(...int &$nums): void { }'), '拒绝 ...int &$nums');
assert(!typeErrors[5].re.test('function ok(...int $nums): void { }'), '...int $nums 不误报');
assert(/[(,=]\s*&\s*\$/.test('swap(&$x, $y);'), '拒绝调用处写 &（首参）');
assert(/[(,=]\s*&\s*\$/.test('f($a, &$b);'), '拒绝调用处写 &（非首参）');
assert(/[(,=]\s*&\s*\$/.test('$r = &$a;'), '拒绝引用变量 $r = &$a');
assert(!/[(,=]\s*&\s*\$/.test('function f(int &$x): void { }'), '声明处 int &$x 不误报');
assert(!/[(,=]\s*&\s*\$/.test('swap($x, $y);'), '正常调用不误报');
assert(/&\s*\$[A-Za-z_]\w*\s*=(?!=)/.test('function bad2(int &$x = 0): void { }'), '拒绝引用参数带默认值');
assert(!/&\s*\$[A-Za-z_]\w*\s*=(?!=)/.test('function ok(int $x = 0): void { }'), '普通默认值不误报');
assert(/\bas\s*&/.test('for ($arr as &$v) { }'), '拒绝 for 循环变量取引用');
assert(!/\bas\s*&/.test('for ($arr as $v) { }'), 'for ($arr as $v) 不误报');
assert(!/\bas\s*&/.test('use A\\B as C;'), 'use as 别名不误报');
// null 赋值边界
assert(/\$[A-Za-z_]\w*\s*:\s*[A-Za-z_][\w\\]*(?:\[\])*\s*=\s*null\b/.test('$a:int = null;'), '拒绝 null 赋给非空类型');
assert(!/\$[A-Za-z_]\w*\s*:\s*[A-Za-z_][\w\\]*(?:\[\])*\s*=\s*null\b/.test('$b:?int = null;'), '?int = null 不误报');
assert(!/\$[A-Za-z_]\w*\s*:\s*[A-Za-z_][\w\\]*(?:\[\])*\s*=\s*null\b/.test('public ?int $age = null;'), '类属性 ?int = null 不误报');
assert(/^\s*\$[A-Za-z_]\w*\s*=\s*null\s*;/.test('$a = null;'), '拒绝 $a = null 无法推导类型');
assert(!/^\s*\$[A-Za-z_]\w*\s*=\s*null\s*;/.test('$a:?int = null;'), '$a:?int = null 不误报');
// 三个点
assert(typeErrors[6].re.test('for (0...3 as $i) { }'), '拒绝 0...3 三点区间');
assert(!typeErrors[6].re.test('for (0..3 as $i) { }'), '0..3 闭区间不误报');
assert(!typeErrors[6].re.test('function ok(...int $nums): void { }'), '可变参数 ... 不误报');
// or 兜底块之后不能再接成员访问（15.错误处理）
assert(/\bor\s*\{[^{}]*\}\s*(?:->|::)/.test('$name = findUser(1) or { guest }->name;'), '拒绝 or 块后接 ->');
assert(!/\bor\s*\{[^{}]*\}\s*(?:->|::)/.test('$v = $arr->get(10) or { -1 };'), 'or { v } 正常收尾不误报');
// enum 限制（11.枚举）
assert(/^\s*enum\s+[A-Za-z_]\w*[^{]*\b(?:extends|implements)\b/.test('enum Color: string extends Base {'), '拒绝 enum extends');
assert(/^\s*(?:public|protected|private)\b[^;{}]*\$/.test('    public ?string $nickname;'), 'enum 属性模式可识别');
assert(!/^\s*(?:public|protected|private)\b[^;{}]*\$/.test('    public Color DEFAULT = Color::Red;'), 'enum 常量不误报为属性');
assert(!/^\s*(?:public|protected|private)\b[^;{}]*\$/.test('    case Red = "red";'), 'case 不误报为属性');

console.log('\n[4] 编译产物与源码同步（server/out/server.js 是 LSP 实际加载的文件）');
const serverOut = fs.readFileSync(path.join(__dirname, '..', 'server', 'out', 'server.js'), 'utf8');
assert(!/echo\|print\|global/.test(serverOut), '编译产物不包含旧的 print 禁用规则');
assert(/echo\|global\|unset/.test(serverOut), '编译产物包含更新后的禁用词表');

console.log('\n[7] 回归样例应为规范内写法');
const samplePath = path.join(__dirname, 'regression.tp');
if (fs.existsSync(samplePath)) {
    const sample = fs.readFileSync(samplePath, 'utf8');
    for (const line of sample.split(/\r?\n/)) {
        const hits = forbidden.filter(r => r.re.test(line)).map(r => r.name);
        assert(hits.length === 0, `样例: ${line.trim()}`, hits.join(','));
    }
} else {
    assert(false, 'test/regression.tp 存在', '文件不存在');
}

console.log(`\n${'='.repeat(50)}`);
console.log(`Results: ${passed} passed, ${failed} failed`);
console.log(`${'='.repeat(50)}`);
process.exit(failed > 0 ? 1 : 0);
