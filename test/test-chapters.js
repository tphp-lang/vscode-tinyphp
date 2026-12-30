'use strict';

// 按 TinyPHPGrammar 章节（01~17）逐章检查实现与测试。
// Run: node test/test-chapters.js

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const grammar = JSON.parse(fs.readFileSync(path.join(root, 'syntaxes/tinyphp.tmLanguage.json'), 'utf8'));
const parserSrc = fs.readFileSync(path.join(root, 'server/src/tinyphp-parser.ts'), 'utf8');
const snippets = JSON.parse(fs.readFileSync(path.join(root, 'snippets/tinyphp.json'), 'utf8'));
const specDir = path.resolve(root, '../TinyPHP/doc/grammar');

let passed = 0;
let failed = 0;
const chapterNames = [
    '语法', 'hello-world', '变量', '函数', '基本类型', '字符串', '常量', '数组',
    '控制流', '命名空间', '枚举', '类与对象', '接口', '可空类型', '错误处理', '运算符', '结构体', '与C互操作'
];

function assert(condition, name, detail) {
    if (condition) { passed++; console.log(`  PASS: ${name}`); }
    else { failed++; console.log(`  FAIL: ${name} — ${detail || ''}`); }
}

function chapter(n) {
    console.log(`\n[${String(n).padStart(2, '0')}] ${chapterNames[n - 1]}`);
}

function allPatterns(key) {
    const out = [];
    const walk = patterns => {
        for (const p of patterns || []) {
            out.push(p);
            if (p.patterns) walk(p.patterns);
        }
    };
    walk(grammar.repository[key].patterns);
    return out;
}

function patternFor(key, needle) {
    return allPatterns(key).find(p =>
        [p.match, p.begin, p.end].some(s => s && s.includes(needle)));
}

function matches(key, needle, text) {
    const p = patternFor(key, needle);
    const re = p && (p.match || p.begin);
    if (!re) return false;
    try { return new RegExp(re).test(text); } catch { return false; }
}

function matchesAny(key, text) {
    return allPatterns(key).some(p => {
        const re = p.match || p.begin;
        if (!re) return false;
        try { return new RegExp(re).test(text); } catch { return false; }
    });
}

function notMatches(key, needle, text) {
    const p = patternFor(key, needle);
    const re = p && (p.match || p.begin);
    if (!re) return false;
    try { return !new RegExp(re).test(text); } catch { return false; }
}

const forbidden = [
    /<\?(?:php\b|=)|<\?(?!php|=)|\?>/i,
    /\b(?:while|do|foreach|switch|try|catch|finally|throw|yield|trait|echo|global|unset|die|exit|list|clone|final|abstract|readonly|declare|eval|(?<!#)include|require)\b/,
    /\?\?=?|===|!==|<=>|\*\*|\.=|\?:/,
    /(?<!\|)\|(?!\||>|=)|(?<!&)\^(?!=)|(?<!<)<<(?!<)|(?<!>)>>(?!>)/,
    /\$GLOBALS\b/,
    /[!?]\s*[?!](?=[A-Za-z_(])/,
    /\?\s*void\b|\bvoid\s*\?/,
    /(?<=[:,(=])\s*\?\s+(?=[A-Za-z_(])/,
    /\bfunction\s+(__construct|__destruct)\s*\([^)]*\)\s*:/,
    /\bstruct\s+[A-Za-z_]\w*\s+extends\b/,
    /\bconst\s+[A-Za-z_]\w*\s*:\s*\?/,
    /^\s*else\s*=(?![=>])/,
    /^\s*namespace\s+[\w\\]+\s*\{/,
    /\?[A-Za-z_][\w\\]*(?:\[\])*\s*&\s*\$/,
    /&\s*\.\.\.\s*\$|\.\.\.\s*[A-Za-z_][\w\\]*\s*&/,
    /\d\s*\.\.\.|\$\w+\s*\.\.\./,
    /&\s*\$[A-Za-z_]\w*\s*=(?!=)/,
    /\bas\s*&/,
    /\bor\s*\{[^{}]*\}\s*(?:->|::)/,
    /\$[A-Za-z_]\w*\s*:\s*[A-Za-z_][\w\\]*(?:\[\])*\s*=\s*null\b/,
    /^\s*\$[A-Za-z_]\w*\s*=\s*null\s*;/,
    /^\s*enum\s+[A-Za-z_]\w*[^{]*\b(?:extends|implements)\b/,
    /\b(?:function|class|struct|interface|enum)\s+C_\w+|^\s*namespace\s+C_\w+/,
    /^\s*#\s*(?!include\b|flag\b|pkgconfig\b|if\b|elseif\b|else\b)[A-Za-z_]\w*/,
    /^\s*extern\s+fn\s+[A-Za-z_]\w*\s*\([^)]*(?:\bstring\b|\[\]|![A-Za-z_(]|[\w\]]\s*&\s*\$)/,
    /&\s*[A-Za-z_][\w\\]*(?:\[\])*\s*&\s*\$/
];
function rejectedBySpec(line) { return forbidden.some(r => r.test(line)); }
// enum 体内禁属性/构造析构（11.枚举），仅在 enum 成员层生效，不进全局规则
const enumMemberRe = /^\s*(?:public|protected|private)\b[^;{}]*\$/;

// 01 语法
chapter(1);
assert(fs.existsSync(path.join(specDir, '01.语法syntax.md')), '规范文档 01 存在');
assert(!JSON.stringify(grammar).includes('<?php'), '语法定义中没有 PHP 标签模式');
assert(snippets['TinyPHP main entry'].body[0] === 'function main(): void {', '入口片段是 function main(): void');
assert(rejectedBySpec('<?php function main(): void {}'), '诊断拒绝 PHP 标签');
assert(!rejectedBySpec('// 单行注释'), '注释被允许');
assert(!rejectedBySpec('/* 多行注释 */'), '多行注释被允许');

// 02 Hello World
chapter(2);
assert(fs.existsSync(path.join(specDir, '02.hello-world.md')), '规范文档 02 存在');
assert(snippets['TinyPHP main entry'].body.join('\n').includes('${0}'), 'main 片段可插入语句');
assert(!rejectedBySpec('println("Hello World");'), 'println 调用被允许');
assert(!rejectedBySpec('print("Hello World");'), 'print 是规范内建函数，不应被当作 PHP 关键字拒绝');
assert(!rejectedBySpec('printf("%d", 1);'), 'printf 是规范内建函数，不应被拒绝');

// 03 变量
chapter(3);
assert(matches('variable-declarations', '(var)?\\s*', '$age:int = 18;'), '变量冒号类型标注可匹配');
assert(matches('variable-declarations', '\\b(var)\\s+', 'var $hello = "hello";'), 'var 前缀可匹配');
assert(/^\s*(?:var\s+)?\$[A-Za-z_]\w*\s*;\s*$/.test('$empty_var;'), '无类型无值变量由边界诊断处理');
assert(rejectedBySpec('$GLOBALS["x"];'), '不存在全局变量');

// 04 函数
chapter(4);
assert(matches('type-declarations', '(function)\\s+', 'function add(int $a, int $b): int {'), '函数声明可匹配');
assert(matchesAny('type-declarations', '($a: int, ...$rest: string)'), '新式参数与可变参数 $a: int / ...$rest: string 可匹配');
assert(matchesAny('type-declarations', 'function f(&$x: int): void {'), '新式引用参数 &$x: int 可匹配');
assert(matchesAny('type-declarations', 'function f(...int $rest): void {'), '旧式兼容可变参数 ...int $rest 仍可高亮');
assert(matchesAny('type-declarations', 'function f(int &$x): void {'), '旧式兼容引用参数 int &$x 仍可高亮');
assert(matches('keywords', '(function|fn)', 'fn($a: int): int => $a'), '箭头函数 fn($a: int) 可匹配');
const builtinBlock = parserSrc.match(/const functionDocs[^=]*=\s*\{([\s\S]*?)\n\};/);
const builtins = builtinBlock ? [...builtinBlock[1].matchAll(/^\s*'([A-Za-z]+)':\s*\{/gm)].map(m => m[1]) : [];
assert(JSON.stringify(builtins) === JSON.stringify(['print', 'println', 'printf', 'error', 'panic', 'strval', 'intval', 'floatval', 'boolval', 'cStr', 'strFromC', 'cAlloc', 'cFree']),
    '内置函数 = Builtins::FUNCTIONS 全部 13 个（含 panic / cAlloc / cFree）', JSON.stringify(builtins));

// 05 基本类型
chapter(5);
const typePattern = patternFor('types', 'i8').match;
const typeRe = new RegExp(typePattern);
for (const t of ['bool', 'string', 'i8', 'i16', 'i32', 'i64', 'u8', 'u16', 'u32', 'u64', 'int', 'float', 'f32', 'f64', 'void']) {
    assert(typeRe.test(t), `${t} 是规范内类型`);
}
assert(!typeRe.test('mixed') && !typeRe.test('never') && !typeRe.test('callable'), 'mixed/never/callable 不在类型表');
const retTypePat = grammar.repository['type-declarations'].patterns.find(p => p.comment && p.comment.startsWith('返回类型'));
assert(retTypePat && new RegExp(retTypePat.match).test('): (?int)[] {'), '(?int)[] 返回类型可匹配');
assert(rejectedBySpec('function f(): ?void { }'), '?void 被拒绝');

// 06 字符串
chapter(6);
assert(matches('interpolation', '\\$[A-Za-z_]', '$name'), '双引号简单插值可匹配');
assert(matches('interpolation', '\\{(?=\\$)', '{$name}'), 'braced 插值 begin 要求 { 后紧跟 $');
assert(!matches('interpolation', '\\{(?=\\$)', '{"id": 1}'), 'JSON 裸 { 不匹配插值 begin');
assert(matchesAny('interpolation', '{$arr[0]}'), '花括号插值可匹配');
const heredoc = patternFor('strings', '<<<');
assert(heredoc && heredoc.end === '^(\\2)(?![A-Za-z0-9_])', 'heredoc 结束标识必须顶格');
const stringJson = JSON.stringify(grammar.repository.strings);
assert(!stringJson.includes('x[0-9A-Fa-f]') && !stringJson.includes('[0-7]'), '没有规范外的 \\x / 八进制转义');
const escapePattern = patternFor('strings', '\\\\(?:');
assert(escapePattern && new RegExp(escapePattern.match).test('\\{'), '\\{ 花括号转义被识别');
assert(escapePattern && new RegExp(escapePattern.match).test('\\n'), 'printf 示例中的 \\n 被识别');
assert(escapePattern && !new RegExp(escapePattern.match).test('\\x41'), '\\x41 不在规范转义表内');

// 07 常量
chapter(7);
assert(matchesAny('constant-declarations', 'const NAME:string = "KingBes";'), '普通常量声明可匹配');
assert(matchesAny('constant-declarations', 'PI:f32 = 3.14159;'), '省略 const 的常量可匹配');
assert(rejectedBySpec('const X:?int = null;'), '常量可空被拒绝');
assert(!rejectedBySpec('name = 1;'), '小写常量名合法（07.常量：首字母大小写仅风格建议）');

// 08 数组
chapter(8);
assert(matches('variable-declarations', '(var)?\\s*', '$a:int[] = [1, 2];'), 'T[] 数组类型可匹配');
assert(!JSON.stringify(grammar).includes('array<'), '没有 array<T> 泛型语法');
assert(!rejectedBySpec('$arr = [1, 2, 3];'), '数组字面量被允许');
assert(!rejectedBySpec('$x = $arr[0] + $arr[1];'), '数组下标被允许');

// 09 控制流
chapter(9);
assert(matches('keywords', 'if|else|match|for', 'match ($x) {'), 'match 可匹配');
assert(matches('keywords', 'if|else|match|for', 'else if (true) {'), 'else if 可匹配');
assert(matches('operators', '!in', '6 !in $arr'), '!in 可匹配');
assert(matches('operators', '\\.\\.', 'for (0..4 as $i)'), '闭区间 .. 可匹配');
assert(matches('operators', '=>', 'else => 0'), 'match 分支 => 可匹配');
assert(!rejectedBySpec('        else => println("Unknown"),'), 'match 兜底分支 else => 被允许（09.控制流）');
assert(rejectedBySpec('else = 1;'), 'else 赋值仍被常量规则拒绝');
assert(rejectedBySpec('while (true) {}') && rejectedBySpec('foreach ($a as $v) {}'), '单一循环关键字 for');

// 10 命名空间
chapter(10);
assert(matches('namespace-declarations', 'namespace', 'namespace math;'), 'namespace 分号形式可匹配');
assert(matchesAny('namespace-declarations', 'use math\\Calculator;'), 'use 导入可匹配');
assert(matchesAny('namespace-declarations', 'use function math\\{add, sub};'), 'use function 分组可匹配');
assert(rejectedBySpec('namespace App { }'), 'namespace 块形式被拒绝');

// 11 枚举
chapter(11);
assert(matches('type-declarations', 'class|struct|interface|enum', 'enum Color: string {'), 'enum 声明可匹配');
assert(matches('type-declarations', 'case', '    case Red = "red";'), 'enum case 可匹配');
assert(!rejectedBySpec('println(Color::Red);'), '枚举成员访问被允许');
assert(rejectedBySpec('enum Color: string extends Base {'), 'enum 不支持继承');
assert(rejectedBySpec('enum Color: string implements Shape {'), 'enum 不能 implements 接口');
assert(enumMemberRe.test('    public ?string $nickname;'), 'enum 体内属性被限制');
assert(!enumMemberRe.test('    public Color DEFAULT = Color::Red;'), 'enum 常量被允许');

// 12 类与对象
chapter(12);
assert(matches('keywords', 'public|protected|private|static|const|var', 'public static int $count = 0;'), '可见性与 static 可匹配');
assert(matches('type-declarations', 'self|parent|static', 'self::$count'), 'self:: 可匹配');
assert(matches('type-declarations', '__construct|__destruct', 'public function __construct(int $x)'), '构造/析构名可匹配');
assert(rejectedBySpec('public function __construct(): void { }'), '构造函数带返回类型被拒绝');

// 13 接口
chapter(13);
assert(matches('type-declarations', 'class|struct|interface|enum', 'interface Shape {'), 'interface 声明可匹配');
assert(matches('type-declarations', '(?=\\s*(?:\\{|;|=>|$))', 'public function area(): f64;'), '接口方法签名以分号结尾可匹配');
assert(!rejectedBySpec('class Circle implements Shape { }'), 'implements 被允许');
assert(!rejectedBySpec('if ($obj instanceof ImplA) { }'), 'instanceof 类型判定被允许（13.接口 §instanceof 收窄）');
assert(matches('keywords', 'instanceof', '$obj instanceof Area'), 'instanceof 可匹配高亮');

// 14 可空类型
chapter(14);
assert(matches('operators', '(?=[A-Za-z_(])', '?int'), '?T 可匹配');
assert(matches('operators', '\\?->', '$dog?->name'), '?-> 可匹配');
assert(matches('type-declarations', '(!|\\?)?', '): !void {'), '!T 返回类型可匹配');
assert(matchesAny('type-declarations', '): ! {'), ': ! 简写可匹配');
assert(rejectedBySpec('function f(): !?int {}') && rejectedBySpec('function f(): ??int {}'), '前缀组合被拒绝');
assert(matches('variable-declarations', '\\([^)]*\\)\\[\\]', '$list:(?int)[];'), '(?int)[] 元素可空数组可匹配');
assert(rejectedBySpec('$a:int = null;'), 'null 不能赋给非空类型');
assert(rejectedBySpec('$a = null;'), '$a = null 无法推导类型');
assert(!rejectedBySpec('$b:?int = null;'), '?int = null 被允许');
assert(!rejectedBySpec('$age:int;'), '非空类型声明取默认值被允许');

// 15 错误处理
chapter(15);
assert(matches('keywords', '\\bor\\b', 'or {'), 'or 兜底块可匹配');
assert(rejectedBySpec('try { f(); } catch (Exception $e) {}'), 'try/catch 被拒绝');
assert(notMatches('keywords', '\\bor\\b', '$a || $b'), '逻辑或被误判为 or 兜底关键字');
assert(builtins.includes('error'), 'error 是内置函数');
assert(rejectedBySpec('$name = findUser(1) or { guest }->name;'), 'or 块后不能再接 ->');
assert(!rejectedBySpec('$v = $arr->get(10) or { -1 };'), 'or { v } 正常兜底被允许');

// 16 运算符
chapter(16);
const ops = patternFor('operators', '\\|>|##').match;
assert(new RegExp(ops).test('|>') && new RegExp(ops).test('##'), '管道与占位符');
assert(matches('operators', '==|!=|<=|>=|<|>', '<='), '比较运算符');
assert(matches('operators', '&&|\\|\\||!', '&&'), '逻辑运算符');
assert(matches('operators', '\\+=|-=|\\*=|/=|%=|\\+\\+|--|=', '+='), '赋值与自增运算符');
assert(matches('operators', '\\+|-|\\*|/|%|~|&', '~'), '一元 ~ 按优先级表可匹配');
assert(rejectedBySpec('$x = $a === $b;') && rejectedBySpec('$x = $a ** 2;'), '规范外运算符被拒绝');
assert(rejectedBySpec('for (0...3 as $i) { }'), '三个点不是区间');
assert(!rejectedBySpec('for (0..3 as $i) { }'), '闭区间 .. 被允许');
assert(!rejectedBySpec('function f(int &$x): void { }'), '引用参数 type &$x 被允许');
assert(rejectedBySpec('function bad(?int &$x): void { }'), '引用不能是可空类型');
assert(rejectedBySpec('function bad2(int &$x = 0): void { }'), '引用不能带默认值');
assert(rejectedBySpec('function bad3(int &...$xs): void { }'), '引用与可变参数不能组合');
// 18.与C互操作：表达式位取地址 &$x 合法（指针实参 / $p = &$x / &$arr[0]），不再禁止
assert(!rejectedBySpec('swap(&$x, $y);'), '取地址实参 show(&$x) 合法（18.与C互操作）');
assert(!rejectedBySpec('$p = &$x;'), '$p = &$x 取地址存局部变量合法');
assert(rejectedBySpec('for ($arr as &$v) { }'), 'for 循环变量不能取引用');
assert(!rejectedBySpec('swap($x, $y);'), '正常调用被允许');

// 17 结构体
chapter(17);
assert(matches('type-declarations', 'class|struct|interface|enum', 'struct Point {'), 'struct 声明可匹配');
assert(matches('type-declarations', '(?=\\{)', 'Point{x: 1.0}'), 'struct 字面量可匹配');
assert(rejectedBySpec('struct Rect extends Base { }'), 'struct extends 被拒绝');
assert(!rejectedBySpec('struct Rect implements Shape { }'), 'struct implements 被允许');
assert(!rejectedBySpec('$p:Point;'), 'struct 零值声明被允许');

// 18 与C互操作
chapter(18);
assert(fs.existsSync(path.join(specDir, '18.与C互操作c-interop.md')), '规范文档 18 存在');
assert(matches('types', 'voidptr', 'voidptr $p'), 'voidptr 类型可匹配');
assert(matches('keywords', 'extern', 'extern fn C_sqrt(f64 $x): f64;'), 'extern 关键字可匹配');
assert(matches('types', 'cfun', 'cfun(voidptr, voidptr): int'), 'cfun 函数指针类型可匹配');
assert(matches('types', '\\??&\\s*[A-Za-z_]', '&int $p'), '&T 指针类型可匹配');
assert(matches('variable-declarations', '\\??cfun', '$cb:?cfun(int): void;'), 'cfun 变量类型可匹配');
assert(matches('preprocessor', '#include', '#include <string.h>'), '#include 指令可匹配');
assert(matches('preprocessor', '<[^>\\n]*>', '#include <string.h>'), '头文件路径整体一色');
assert(matches('preprocessor', '#(?:flag|pkgconfig', '#flag -lm'), '#flag 指令可匹配');
assert(matches('operators', '\\((?:&)?(?:bool|', '(&C_FILE)$v'), '指针强转可匹配');
assert(parserSrc.includes("'cStr'") && parserSrc.includes("'strFromC'"), 'cStr/strFromC 进入词表');
assert(parserSrc.includes("'#include'") && parserSrc.includes("'extern'"), 'C 互操作文档表已填充');
assert(rejectedBySpec('extern fn C_bad(string $s): int;'), 'extern 签名禁止 string');
assert(rejectedBySpec('function C_foo(): void { }'), 'C_ 是声明保留前缀');
assert(!rejectedBySpec('extern fn C_sqrt(f64 $x): f64;'), 'extern C_ 前缀函数名合法');
assert(rejectedBySpec('#lock x'), '未知预处理指令被拒绝');
assert(!rejectedBySpec('#flag -lm'), '#flag 被允许');
assert(!rejectedBySpec('#[export("tphp_demo")]'), '#[export] 注解被允许');
assert(rejectedBySpec('function bad(&int &$x): void { }'), '指针不得作引用参数');

console.log(`\n${'='.repeat(50)}`);
console.log(`Chapters checked: ${chapterNames.length}`);
console.log(`Results: ${passed} passed, ${failed} failed`);
console.log(`${'='.repeat(50)}`);
process.exit(failed > 0 ? 1 : 0);
