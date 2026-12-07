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
    { re: /\b(?:while|do|foreach|switch|try|catch|finally|throw|yield|trait|echo|global|unset|die|exit|list|final|abstract|readonly|declare|eval|(?<!#)include|require|call_user_func(?:_array)?|assert|create_function|compact|extract|debug_backtrace|get_defined_vars|func_get_args)\b/, name: 'PHP 关键字/函数' },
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
    { re: /&\s*[A-Za-z_][\w\\]*(?:\[\])*\s*&\s*\$/, name: '指针作引用参数' },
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
    '    printf("%d", 1);',
    '    $p = &$x;',
    '    show(&$x);',
    'extern fn C_sqrt(f64 $x): f64;',
    '#include <stdio.h>'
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

console.log('\n[3.7] 数字分隔符（05.基本类型）');
// _ 必须夹在两个数字之间：1_ 结尾 / 1__0 连续是编译错；1_000 合法
assert(/\d(?:__+|_(?!\d))/.test('println(1_);'), '数字分隔符结尾下划线被识别');
assert(/\d(?:__+|_(?!\d))/.test('println(1__0);'), '连续下划线被识别');
assert(!/\d(?:__+|_(?!\d))/.test('println(1_000);'), '1_000 合法不误报');
assert(!/\d(?:__+|_(?!\d))/.test('println(100_000);'), '100_000 合法不误报');

console.log('\n[4] 参数类型必须写明；可变参数/引用参数不被误报');
assert(untypedParam.test('$x'), '未标注类型的 $x 被识别');
assert(!untypedParam.test('int $x'), 'int $x 不误报');
assert(!untypedParam.test('...int $rest'), '...int $rest 是合法可变参数');
assert(untypedParam.test('...$rest'), '...$rest 缺少类型');
assert(!untypedParam.test('int &$x'), 'int &$x 是合法引用参数');
assert(untypedParam.test('&$x'), '&$x 缺少类型');

console.log('\n[5] 常量命名/变量边界');
assert(/^\s*(?:const\s+)?([a-z]\w*)\s*(?::[^=;]+)?=(?!>)/.test('name = 1;'), '小写常量名被识别');
assert(!/^\s*(?:const\s+)?([a-z]\w*)\s*(?::[^=;]+)?=(?!>)/.test('$name = 1;'), '变量不按常量处理');
assert(!/^\s*(?:const\s+)?([a-z]\w*)\s*(?::[^=;]+)?=(?!>)/.test('else => println("Unknown"),'), 'match 模式 else => 不按常量处理（09.控制流）');
assert(!/^\s*(?:const\s+)?([a-z]\w*)\s*(?::[^=;]+)?=(?!>)/.test('    Dog => println("Dog"),'), 'match 模式 Dog => 不误报');
assert(/^\s*(?:const\s+)?([a-z]\w*)\s*(?::[^=;]+)?=(?!>)/.test('else = 1;'), '真正的 else 赋值仍被识别');
assert(/^\s*(?:var\s+)?(\$[A-Za-z_]\w*)\s*;\s*$/.test('    $x;'), '无类型无值的变量被识别');
assert(!/^\s*(?:var\s+)?(\$[A-Za-z_]\w*)\s*;\s*$/.test('    $x->method();'), '方法调用不误报');

console.log('\n[6] 类/结构体边界（12.类、17.结构体）');
assert(/\bfunction\s+(__construct|__destruct)\s*\([^)]*\)\s*:/.test('public function __construct(): void { }'), '构造/析构函数带返回类型被拒绝');
assert(/\bstruct\s+[A-Za-z_]\w*\s+extends\b/.test('struct Rect extends Base {'), 'struct extends 被拒绝');
assert(/^\s*(?:public|protected|private)\s+(?:[A-Za-z_]\w*\s+)?([a-z]\w*)\s*=/.test('    public name = 1;'), '类常量小写名被拒绝');
assert(!/\bstruct\s+[A-Za-z_]\w*\s+extends\b/.test('struct Rect implements Shape {'), 'struct implements 不误报');

console.log('\n[3] 引用与 null 边界（14.可空类型 / 16.运算符 §引用 / 18.与C互操作）');
// 引用参数：声明处 & 合法，可空引用 / 默认值 / 可变参数组合 / as & 非法；
// 表达式位取地址 &$x 合法（18.与C互操作）：指针实参、$p = &$x、&$arr[0]
assert(!typeErrors[4].re.test('function f(int &$x): void { }'), 'int &$x 合法引用参数不误报');
assert(typeErrors[4].re.test('function bad(?int &$x): void { }'), '拒绝 ?int &$x 可空引用');
assert(typeErrors[4].re.test('function bad(?Point &$p): void { }'), '拒绝 ?Point &$p 可空引用');
assert(!typeErrors[4].re.test('function g(?string $name = null) { }'), '?string $name 不误报');
assert(typeErrors[5].re.test('function bad5(&int &$x): void { }'), '拒绝指针作引用参数 &int &$x');
assert(!typeErrors[5].re.test('function ok6(&int $p): void { }'), '指针参数 &int $p 不误报');
assert(!typeErrors[5].re.test('function ok7(int &$x): void { }'), '普通引用参数 int &$x 不误报');
assert(typeErrors[6].re.test('function bad3(int &...$xs): void { }'), '拒绝 int &...$xs');
assert(typeErrors[6].re.test('function bad4(...int &$nums): void { }'), '拒绝 ...int &$nums');
assert(!typeErrors[6].re.test('function ok(...int $nums): void { }'), '...int $nums 不误报');
assert(!/\binclude\b/.test('#include <stdio.h>'.replace(/(?<!#)\binclude\b,?/g, '')) || !/(?<!#)\binclude\b/.test('#include <stdio.h>'), '#include 不被 include 禁令误伤');
assert(/(?<!#)\binclude\b/.test('include "x.php";'), '裸 include 仍被拒绝');
assert(/&\s*\$[A-Za-z_]\w*\s*=(?!=)/.test('function bad2(int &$x = 0): void { }'), '拒绝引用参数带默认值');
assert(!/&\s*\$[A-Za-z_]\w*\s*=(?!=)/.test('function ok(int $x = 0): void { }'), '普通默认值不误报');
assert(/\bas\s*&/.test('for ($arr as &$v) { }'), '拒绝 for 循环变量取引用');
assert(!/\bas\s*&/.test('for ($arr as $v) { }'), 'for ($arr as $v) 不误报');
assert(!/\bas\s*&/.test('use A\\B as C;'), 'use as 别名不误报');
// 取地址表达式（18.与C互操作 §取地址）：合法，server.ts 已删除"调用处不写 &"诊断
const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server', 'src', 'server.ts'), 'utf8');
assert(!serverSrc.includes('[(,=]'), 'server.ts 已删除"调用处不写 &"诊断（18 章取地址表达式合法）');

console.log('\n[3.5] 字符串插值边界（06.字符串，与编译器 ParserExprTrait 对齐）');
// weak<T> 弱引用规则（14.可空类型 §weak）
assert(/\?\s*weak\s*</.test('?weak<Node> $w = null;'), '?weak<T> 可空弱引用被识别');
assert(!/\?\s*weak\s*</.test('$w:weak<Node> = $a;'), '普通 weak<Node> 不误报');
assert(/weak\s*<[^>]*>\s*\[\]/.test('$arr:weak<Node>[] = [];'), 'weak<T>[] 弱引用数组被识别');
assert(!/weak\s*<[^>]*>\s*\[\]/.test('$w:weak<Node> = $a;'), '普通 weak<Node> 不误报数组');
assert(/weak\s*<\s*(?:int|string|bool|f64|f32|i8|i16|i32|i64|u8|u16|u32|u64|float|voidptr|cfun)\s*>/.test('$w:weak<int> = null;'), 'weak<内置类型> 被识别');
assert(!/weak\s*<\s*(?:int|string|bool|f64|f32|i8|i16|i32|i64|u8|u16|u32|u64|float|voidptr|cfun)\s*>/.test('$w:weak<Node> = $a;'), 'weak<Node> 具体类不误报');
// 插值 { 后必须紧跟 $（编译器 if ($c === '{' && $raw[$i+1] === '$')），{foo()}/{CONST} 为字面量
const bareThisRe = /"((?:[^"\\]|\\.)*)"/g;
function hasBareThis(line) {
    let hit = false;
    for (const m of line.matchAll(bareThisRe)) {
        if (/(?<![\\{])\$this\b/.test(m[1])) hit = true;
    }
    return hit;
}
assert(hasBareThis('println("hello $this->name");'), '裸 $this 插值被识别');
assert(!hasBareThis('println("hello {$this->name}");'), '带花括号的 {$this->name} 不误报');
assert(!hasBareThis('println("escaped \\$this ok");'), '转义 \\$this 不误报');
assert(!hasBareThis("println('bare $this in single quotes');"), '单引号字符串不插值，不误报');
// null 赋值边界
assert(/\$[A-Za-z_]\w*\s*:\s*[A-Za-z_][\w\\]*(?:\[\])*\s*=\s*null\b/.test('$a:int = null;'), '拒绝 null 赋给非空类型');
assert(!/\$[A-Za-z_]\w*\s*:\s*[A-Za-z_][\w\\]*(?:\[\])*\s*=\s*null\b/.test('$b:?int = null;'), '?int = null 不误报');
assert(!/\$[A-Za-z_]\w*\s*:\s*[A-Za-z_][\w\\]*(?:\[\])*\s*=\s*null\b/.test('public ?int $age = null;'), '类属性 ?int = null 不误报');
assert(/^\s*\$[A-Za-z_]\w*\s*=\s*null\s*;/.test('$a = null;'), '拒绝 $a = null 无法推导类型');
assert(!/^\s*\$[A-Za-z_]\w*\s*=\s*null\s*;/.test('$a:?int = null;'), '$a:?int = null 不误报');
// 三个点
assert(typeErrors[7].re.test('for (0...3 as $i) { }'), '拒绝 0...3 三点区间');
assert(!typeErrors[7].re.test('for (0..3 as $i) { }'), '0..3 闭区间不误报');
assert(!typeErrors[7].re.test('function ok(...int $nums): void { }'), '可变参数 ... 不误报');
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
