'use strict';

// 校验规范内写法不触发诊断、规范外写法被拒绝。
// 参数解析与检查直接调用 server/out/tinyphp-parser.js 的真实导出函数（不再测静态正则副本）；
// 端到端 LSP 诊断（含常量首字母大小写放开等）见 test-name-first.js。
// Run: node test/test-diagnostics.js

const fs = require('fs');
const path = require('path');
const TPHP = require('../server/out/tinyphp-parser.js');

let passed = 0;
let failed = 0;
function assert(condition, name, detail) {
    if (condition) { passed++; console.log(`  PASS: ${name}`); }
    else { failed++; console.log(`  FAIL: ${name} — ${detail || ''}`); }
}

const forbidden = [
    { re: /\b(?:while|do|foreach|switch|try|catch|finally|throw|yield|trait|echo|global|unset|die|exit|list|final|abstract|readonly|declare|eval|(?<!#)include|require|call_user_func(?:_array)?|assert|create_function|compact|extract|debug_backtrace|get_defined_vars|func_get_args)\b/, name: 'PHP 关键字/函数' },
    { re: /\$GLOBALS\b|\bClosure::(?:bind|call|fromCallable)\b|__COMPILER_HALT_OFFSET__/, name: 'PHP 超全局/内省' },
    { re: /(?<!\|)\|(?!\||>|=)|(?<!&)\^(?!=)|(?<!<)<<(?!<)|(?<!>)>>(?!>)/, name: '位运算符' },
    { re: /\?\?=?|===|!==|<=>|\*\*|\.=|\?:/, name: '规范外运算符' }
];
const typeErrors = [
    { re: /[!?]\s*[?!](?=[A-Za-z_(])/, name: '前缀组合' },
    { re: /\?\s*void\b|\bvoid\s*\?/, name: '?void' },
    { re: /:\s*\?(?=\s*(?:;|\{|\)|,|$))/, name: '单独的 ?' },
    { re: /(?<=[:,(=])\s*\?\s+(?=[A-Za-z_(])/, name: '? 后有空格' },
    { re: /\d\s*\.\.\.|\$\w+\s*\.\.\./, name: '三个点不是区间' }
];
function tRe(name) { return typeErrors.find(r => r.name === name).re; }

const paramIssues = (paramsStr) => TPHP.checkParamSignatureIssues(paramsStr);
const paramErrors = (paramsStr) => paramIssues(paramsStr).filter(i => i.severity === 'error');
const paramWarnings = (paramsStr) => paramIssues(paramsStr).filter(i => i.severity === 'warning');

console.log('\n[1] 规范内写法不应被拒绝（forbidden / 类型前缀规则）');
const validLines = [
    'function main(): void {',
    '    var $hello = "hello";',
    '    $age:int = 18;',
    '    $age: int = 18;',
    '    $maybe:?int;',
    '    $scores = [90, 85, 77];',
    '    for ($scores as $score) { println($score); }',
    '    for (0..4 as $i) { println($i); }',
    '    $s = match ($age) { 18 => "yes", else => "no" };',
    '    $found = $scores->get(10) or { 0 };',
    '    $n = 8 |> double() |> add(1);',
    '    println(6 !in $scores);',
    '    $text = (string)$age;',
    '    $result: ?string = null;',
    '    $dog: ?Dog = findDog("旺财");',
    '    print("hello");',
    '    printf("%d", 1);',
    '    $p = &$x;',
    '    show(&$x);',
    '#include <stdio.h>'
];
for (const line of validLines) {
    const hits = forbidden.filter(r => r.re.test(line)).map(r => r.name)
        .concat(typeErrors.filter(r => r.re.test(line)).map(r => r.name));
    assert(hits.length === 0, `合法: ${line.trim()}`, hits.join(','));
}

console.log('\n[2] 规范外写法应被拒绝');
for (const [line, name] of [['<?php', 'PHP 开标签'], ['while ($x > 0) { }', 'while 循环'],
    ['foreach ($arr as $v) { }', 'foreach 循环'], ['try { } catch (Exception $e) { }', 'try/catch'],
    ['echo "x";', 'echo'], ['$x = $a ?? $b;', '??'], ['if ($a === $b) { }', '==='],
    ['$x = 2 ** 3;', '**'], ['$x = $a | $b;', '位或'], ['$x = $a ^ $b;', '异或']]) {
    assert(forbidden.some(r => r.re.test(line)) || /<\?(?:php\b|=)|\?>/i.test(line), `拒绝: ${name}`);
}

console.log('\n[3] 类型前缀边界');
assert(tRe('前缀组合').test('function f(): !?int { }'), '拒绝 !?int');
assert(tRe('前缀组合').test('function f(): ?!int { }'), '拒绝 ?!int');
assert(tRe('?void').test('function f(): ?void { }'), '拒绝 ?void');
assert(tRe('单独的 ?').test('function f($x: ?) { }'), '拒绝参数中单独的 ?');
assert(!tRe('单独的 ?').test('function f(): ?int { }'), '不误报 ?int');
assert(tRe('? 后有空格').test('function f($x: ? int) { }'), '拒绝 "? int"');
assert(!tRe('? 后有空格').test('function f(): ?int { }'), '不误报 ?int');
assert(!tRe('? 后有空格').test('$s = $a ? $b : $c;'), '不误报三元运算符');

console.log('\n[4] 参数解析与诊断（直接调用真实导出函数）');
assert(paramErrors('$a: int, $b: string').length === 0, '新式 $a: int 无错误');
assert(paramErrors('$a:int,$b:?string = null').length === 0, '无空格新式与可空默认值无错误');
assert(paramErrors('...$nums: int').length === 0, '新式可变参数 ...$nums: int 无错误');
assert(paramErrors('&$x: int').length === 0, '新式引用参数 &$x: int 无错误');
assert(paramErrors('$p: &int').length === 0, '新式指针参数 $p: &int 无错误（不误判为引用）');
assert(paramErrors('$cb: fn(int, int): int').length === 0, '嵌套括号 fn 类型参数不误判无类型');

assert(paramErrors('$x').length > 0 && paramErrors('$x')[0].message.includes('缺少类型'), '新式缺类型 $x 报缺少类型');
assert(paramErrors('...$rest').length > 0, '缺类型可变参数 ...$rest 被识别');
assert(paramErrors('&$x').length > 0, '缺类型引用参数 &$x 被识别');
assert(paramErrors('...int $rest').length === 0 && paramWarnings('...int $rest').length === 1,
    '旧式 ...int $rest 类型完整不报缺类型错误，仅一条弃用警告');

assert(paramErrors('int $x').length === 0 && paramWarnings('int $x').length === 1,
    '旧式 int $x 只给一条弃用 Warning，不报 Error');
assert(paramWarnings('int $x, string $y').length === 1, '旧式多参数弃用警告每个参数列表至多一条');

assert(paramErrors('&$x: ?int').some(m => m.message.includes('可空')), '拒绝新式可空引用 &$x: ?int');
assert(paramErrors('?int &$x').some(m => m.message.includes('可空')), '兼容拒绝旧式可空引用 ?int &$x');
assert(paramErrors('?string $name = null').length === 0 && paramWarnings('?string $name = null').length === 1,
    '旧式 ?string $name 非引用可空不误报错误（仅弃用警告）');
assert(paramErrors('&$p: &int').some(m => m.message.includes('指针不得作引用')), '拒绝新式指针作引用 &$p: &int');
assert(!paramIssues('$p: &int').length, '指针参数 $p: &int 不误报');
assert(paramErrors('&$x: int = 0').some(m => m.message.includes('默认值')), '拒绝新式引用参数带默认值');
assert(paramErrors('int &$x = 0').some(m => m.message.includes('默认值')), '拒绝旧式引用参数带默认值');
assert(paramIssues('$x: int = 0').length === 0, '普通参数默认值不误报');
assert(paramErrors('...&$xs: int').length > 0 || paramIssues('int &...$xs').length > 0, '引用与可变参数组合被拒绝');

console.log('\n[4.5] parseParamItems 解析结构准确');
const items = TPHP.parseParamItems('private $label: string, $init: int = 5, ...$extra: int');
assert(items.length === 3 && items[0].name === '$label' && items[0].type === 'string', '属性提升参数 private $label: string 正确解析');
assert(items[1].name === '$init' && items[1].type === 'int' && items[1].default === '5', '带默认值参数 $init 解析正确');
assert(items[2].variadic && items[2].type === 'int' && items[2].name === '$extra', '可变参数 ...$extra 解析正确');
const cItems = TPHP.parseParamItems('$w: ?C_webview_t, $fn: cfun(voidptr, voidptr): void');
assert(cItems.length === 2 && cItems[0].type === '?C_webview_t' && cItems[1].type === 'cfun(voidptr, voidptr): void',
    '可空句柄与含逗号 cfun 类型参数括号配对解析正确');
const seg = TPHP.findParamListRanges('function each($p: fn(int, int): bool, $x: int): void {')[0];
assert(seg && seg.content.includes('$x: int'), 'findParamListRanges 支持参数类型含嵌套括号 fn(int, int): bool');

console.log('\n[5] 变量与结构体边界');
assert(/^\s*(?:var\s+)?(\$[A-Za-z_]\w*)\s*;\s*$/.test('    $x;'), '无类型无值的变量被识别');
assert(!/^\s*(?:var\s+)?(\$[A-Za-z_]\w*)\s*;\s*$/.test('    $x->method();'), '方法调用不误报');
assert(/\bfunction\s+(__construct|__destruct)\s*\([^)]*\)\s*:/.test('public function __construct(): void { }'), '构造/析构函数带返回类型被拒绝');
assert(/\bstruct\s+[A-Za-z_]\w*\s+extends\b/.test('struct Rect extends Base {'), 'struct extends 被拒绝');
assert(!/\bstruct\s+[A-Za-z_]\w*\s+extends\b/.test('struct Rect implements Shape {'), 'struct implements 不误报');

console.log('\n[3.7] 数字分隔符（05.基本类型）');
assert(tRe('三个点不是区间').test('for (0...3 as $i) { }'), '拒绝 0...3 三点区间');
assert(!tRe('三个点不是区间').test('for (0..3 as $i) { }'), '0..3 闭区间不误报');
assert(tRe('三个点不是区间').test('println(1_);') === false && /\d(?:__+|_(?!\d))/.test('println(1_);'), '数字分隔符结尾下划线被识别');

console.log('\n[3.5] 字符串插值与 weak / null / enum 边界');
assert(/\?\s*weak\s*</.test('?weak<Node> $w = null;'), '?weak<T> 可空弱引用被识别');
assert(!/\?\s*weak\s*</.test('$w: weak<Node> = $a;'), '普通 weak<Node> 不误报');
assert(/weak\s*<[^>]*>\s*\[\]/.test('$arr: weak<Node>[] = [];'), 'weak<T>[] 弱引用数组被识别');
assert(/weak\s*<\s*(?:int|string|bool|f64|f32|i8|i16|i32|i64|u8|u16|u32|u64|float|voidptr|cfun)\s*>/.test('$w: weak<int> = null;'), 'weak<内置类型> 被识别');
assert(!/weak\s*<\s*(?:int|string|bool|f64|f32|i8|i16|i32|i64|u8|u16|u32|u64|float|voidptr|cfun)\s*>/.test('$w: weak<Node> = $a;'), 'weak<Node> 具体类不误报');

const bareThisRe = /"((?:[^"\\]|\\.)*)"/g;
function hasBareThis(line) {
    for (const m of line.matchAll(bareThisRe)) if (/(?<![\\{])\$this\b/.test(m[1])) return true;
    return false;
}
assert(hasBareThis('println("hello $this->name");'), '裸 $this 插值被识别');
assert(!hasBareThis('println("hello {$this->name}");'), '带花括号的 {$this->name} 不误报');
assert(!hasBareThis('println("escaped \\$this ok");'), '转义 \\$this 不误报');

assert(/\$[A-Za-z_]\w*\s*:\s*[A-Za-z_][\w\\]*(?:\[\])*\s*=\s*null\b/.test('$a: int = null;'), '拒绝 null 赋给非空类型');
assert(!/\$[A-Za-z_]\w*\s*:\s*[A-Za-z_][\w\\]*(?:\[\])*\s*=\s*null\b/.test('$b: ?int = null;'), '?int = null 不误报');
assert(/^\s*\$[A-Za-z_]\w*\s*=\s*null\s*;/.test('$a = null;'), '拒绝 $a = null 无法推导类型');
assert(!/^\s*\$[A-Za-z_]\w*\s*=\s*null\s*;/.test('$a: ?int = null;'), '$a: ?int = null 不误报');
assert(/\bor\s*\{[^{}]*\}\s*(?:->|::)/.test('$name = findUser(1) or { guest }->name;'), '拒绝 or 块后接 ->');
assert(!/\bor\s*\{[^{}]*\}\s*(?:->|::)/.test('$v = $arr->get(10) or { -1 };'), 'or { v } 正常收尾不误报');
assert(/^\s*enum\s+[A-Za-z_]\w*[^{]*\b(?:extends|implements)\b/.test('enum Color: string extends Base {'), '拒绝 enum extends');
assert(/^\s*(?:public|protected|private)\b[^;{}]*\$/.test('    public $nickname: ?string;'), 'enum 新式属性模式可识别');
assert(!/^\s*(?:public|protected|private)\b[^;{}]*\$/.test('    public DEFAULT = Color::Red;'), 'enum 新式常量不误报为属性');

console.log('\n[4] 编译产物与真实参数检查器已接入');
const serverOut = fs.readFileSync(path.join(__dirname, '..', 'server', 'out', 'server.js'), 'utf8');
assert(serverOut.includes('checkParamSignatureIssues'), '编译产物 server.js 已接入 checkParamSignatureIssues');
assert(!serverOut.includes('常量名首字母必须大写'), '编译产物已移除常量首字母必须大写旧规则');
assert(!serverOut.includes('const 不在最前'), '编译产物已移除类内 const 不在最前旧规则');

console.log('\n[7] 回归样例不含规范外关键字');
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
