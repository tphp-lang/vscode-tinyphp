'use strict';

import {
    CompletionItem,
    CompletionItemKind,
    InsertTextFormat,
    SignatureInformation,
    ParameterInformation
} from 'vscode-languageserver/node';

// ============================================================================
// TPHP 词表：严格按 TinyPHPGrammar 文档（01~18 章）定义
// 规范未定义的 PHP/C 扩展不进入高亮、补全与悬停数据源。
// 导出函数签名保持不变，供 server.ts 复用。
// ============================================================================

interface KeywordDoc {
    description: string;
    category: string;
}

const keywordDocs: Record<string, KeywordDoc> = {
    // 声明（01/04/07/10/12/13/17）
    'function': { description: '函数声明。参数类型必填，返回类型可省略（省略等价于 : void）。', category: 'Declaration' },
    'fn': { description: '箭头函数：fn(int $a): int => $a + $b；块体最后一行表达式可隐式返回。', category: 'Declaration' },
    'var': { description: '变量声明前缀，可省略：[var] $name[:Type] [= value];', category: 'Declaration' },
    'const': { description: '普通常量声明前缀，可省略：[const] NAME[:Type] [= value];', category: 'Declaration' },
    'class': { description: '引用语义类型声明：class Name [extends Base] [implements I1, I2] { }', category: 'Declaration' },
    'struct': { description: '值语义类型声明：struct Point { public f64 $x; ... }', category: 'Declaration' },
    'interface': { description: '纯契约类型声明，方法只有签名、以分号结尾。', category: 'Declaration' },
    'enum': { description: '枚举声明：enum Color: string { case Red = "red"; }', category: 'Declaration' },
    'case': { description: '枚举成员声明：case Red;', category: 'Declaration' },
    'namespace': { description: '命名空间声明，位于文件顶部：namespace math;（一个文件一个）', category: 'Module' },
    'use': { description: '导入类/函数/常量：use math\Calculator; use function math\{add, sub};', category: 'Module' },
    'as': { description: '导入别名：use math\Calculator as Calc;', category: 'Module' },
    'self': { description: '当前类（静态上下文，静态绑定）。', category: 'OOP' },
    'parent': { description: '父类（静态上下文）。', category: 'OOP' },
    'public': { description: '默认可见性。', category: 'Modifier' },
    'protected': { description: '仅本类与子类可见。', category: 'Modifier' },
    'private': { description: '仅本类可见。', category: 'Modifier' },
    'static': { description: '静态成员。', category: 'Modifier' },
    'extends': { description: '单继承父类，必须位于 implements 之前。', category: 'OOP' },
    'implements': { description: '实现一个或多个接口。', category: 'OOP' },
    'new': { description: '创建类实例：new Point(1.0, 2.0)。', category: 'OOP' },
    'instanceof': { description: '类型判定：$obj instanceof InterfaceName 返回 bool；判断通过后编译器自动收窄类型（13.接口）。', category: 'OOP' },
    '__construct': { description: '构造函数，不写返回类型；可省略。', category: 'OOP' },
    '__destruct': { description: '析构函数，不写返回类型；引用计数归零时调用。', category: 'OOP' },

    // 控制流（09）；单一循环关键字 for，没有 while/do/foreach/switch
    'if': { description: '条件分支，可写作 if / else if / else，也可作为表达式。', category: 'Control Flow' },
    'else': { description: '条件分支的兜底分支。', category: 'Control Flow' },
    'for': { description: '唯一循环关键字：for ($i = 0; $i < n; $i++) / for ($arr as $v) / for (0..4 as $i)。', category: 'Control Flow' },
    'match': { description: 'match 语句或表达式：match ($x) { "a" => 1, else => 0 };', category: 'Control Flow' },
    'break': { description: '跳出最内层 for 循环。', category: 'Control Flow' },
    'continue': { description: '进入下一轮 for 循环。', category: 'Control Flow' },
    'goto': { description: '跳转到同一函数内的标签：goto loop; / loop:', category: 'Control Flow' },
    'return': { description: '返回值并退出函数；void 函数只能裸 return;', category: 'Control Flow' },
    'or': { description: '错误兜底：expr or { fallback }；不是逻辑或。', category: 'Error Handling' },
    'error': { description: 'error(string $msg): void — 立即 panic 终止程序，永不正常返回。', category: 'Built-in' },

    // 基本类型（05）
    'bool': { description: '布尔类型，默认 false。', category: 'Type' },
    'string': { description: '不可变字节序列（UTF-8），默认 ""。', category: 'Type' },
    'i8': { description: '8 位有符号整数，默认 0。', category: 'Type' },
    'i16': { description: '16 位有符号整数，默认 0。', category: 'Type' },
    'i32': { description: '32 位有符号整数，默认 0。', category: 'Type' },
    'i64': { description: '64 位有符号整数，默认 0。', category: 'Type' },
    'u8': { description: '8 位无符号整数，默认 0。', category: 'Type' },
    'u16': { description: '16 位无符号整数，默认 0。', category: 'Type' },
    'u32': { description: '32 位无符号整数，默认 0。', category: 'Type' },
    'u64': { description: '64 位无符号整数，默认 0。', category: 'Type' },
    'int': { description: 'i32 的别名，默认 0。', category: 'Type' },
    'f32': { description: '32 位浮点数，默认 0.0。', category: 'Type' },
    'f64': { description: '64 位浮点数，默认 0.0。', category: 'Type' },
    'float': { description: 'f32 的别名，默认 0.0。', category: 'Type' },
    'void': { description: '无返回值标记；不是值类型，不能作变量/参数/可空。', category: 'Type' },
    'voidptr': { description: 'C void * 不透明句柄（18.与C互操作）：可赋值、判空、传 extern，不能解引用/算术；零值为 null。', category: 'Type' },
    'cfun': { description: '单字 C 函数指针 cfun(T, U): R（18.与C互操作 §3），与双字 Callable fn(T): R 严格区分；实参只收具名函数。', category: 'Type' },
    'extern': { description: 'extern fn C_sqrt(f64 $x): f64; — 声明 C 函数：无函数体、以分号结尾、只能出现在文件顶层，名字带 C_ 前缀。', category: 'Declaration' },
    'null': { description: '空值字面量，只能赋给可空类型 ?T。', category: 'Constant' },
    'true': { description: '布尔真。', category: 'Constant' },
    'false': { description: '布尔假。', category: 'Constant' },
    'TPHP_VERSION': { description: '预定义常量：TPHP 版本号。', category: 'Constant' }
};

interface FuncDoc {
    description: string;
    signature: string;
    params: { name: string; description: string }[];
    returnType: string;
    throwsException?: boolean;
}

// 内置函数：04.函数 §内置函数 的 8 个 + 18.与C互操作 §5 字符串桥接的 2 个。
const functionDocs: Record<string, FuncDoc> = {
    'print': {
        description: '输出值，不换行。数组按 [...] 递归展开，对象打印类名。',
        signature: 'print(T $v): void',
        params: [{ name: '$v', description: '任意可输出的值' }],
        returnType: 'void'
    },
    'println': {
        description: '输出值并换行。',
        signature: 'println(T $v): void',
        params: [{ name: '$v', description: '任意可输出的值' }],
        returnType: 'void'
    },
    'printf': {
        description: '按格式串输出，转换符与参数类型在编译期检查。',
        signature: 'printf(string $fmt, ...): void',
        params: [
            { name: '$fmt', description: '格式串，支持 %d/%s/%f/%e/%x/%X/%o/%c/%%' },
            { name: '...', description: '按占位符顺序展开的实参' }
        ],
        returnType: 'void'
    },
    'error': {
        description: '输出 panic 信息并终止程序；永不正常返回，可作为 or 兜底块最后一项。',
        signature: 'error(string $msg): void',
        params: [{ name: '$msg', description: '错误信息' }],
        returnType: 'void'
    },
    'strval': { description: '等价于 (string)$v。', signature: 'strval(T $v): string', params: [{ name: '$v', description: '任意值' }], returnType: 'string' },
    'intval': { description: '等价于 (int)$v，超范围 panic。', signature: 'intval(T $v): int', params: [{ name: '$v', description: '任意值' }], returnType: 'int' },
    'floatval': { description: '等价于 (f64)$v。', signature: 'floatval(T $v): f64', params: [{ name: '$v', description: '任意值' }], returnType: 'f64' },
    'boolval': { description: '等价于 (bool)$v；非 bool 转换判定规则尚未定稿。', signature: 'boolval(T $v): bool', params: [{ name: '$v', description: '任意值' }], returnType: 'bool' },
    'cStr': {
        description: '借用 TPHP 字符串的内部缓冲，得到可传给 C 的 voidptr（C 侧 char *）。借出缓冲对 C 侧只读；实参限字符串字面量或变量，表达式结果先赋变量再传入。',
        signature: 'cStr(string $s): voidptr',
        params: [{ name: '$s', description: 'TPHP 字符串（字面量或变量）' }],
        returnType: 'voidptr'
    },
    'strFromC': {
        description: '从 C 的 NUL 结尾 char *（voidptr）拷贝构造 TPHP 字符串，遇 \\0 截断；$p 为 null 时 panic。返回后与源指针生命周期无关。',
        signature: 'strFromC(voidptr $p): string',
        params: [{ name: '$p', description: 'C 字符串指针' }],
        returnType: 'string'
    }
};

// 18.与C互操作词条：extern / 预处理指令 / 指针体系（规范 18 章正式定义）。
const cInteropDocs: Record<string, string> = {
    'extern': 'extern fn C_name(类型 $p): R; — 声明 C 函数：无函数体、以 ; 结束、只能出现在文件顶层；C 符号 = 去掉 C_ 前缀的声明名；签名类型限白名单（数值/bool/指针/句柄/cfun/struct/void）。',
    '#include': '#include <stdio.h> / #include "my_header.h" — 透传 C 头文件，原文进入生成 C 源码头部；只服务于 C 编译器与 extern 原型。',
    '#flag': '#flag -lm / #flag windows -lws2_32 — 透传 C 编译/链接标志；带引号路径按声明文件目录解析为绝对路径，.c 文件作为附加编译源；首词为平台名时按目标平台生效。',
    '#if': '#if windows { #include <windows.h> } — 编译期条件块；条件限平台（windows/linux/darwin）、架构（x86_64/i386/arm64）与 !/&&/|| 组合；块内仅允许预处理指令。',
    '#elseif': '#elseif linux { ... } — 条件编译分支，可多条。',
    '#else': '#else { ... } — 条件编译兜底分支，至多一个且在末尾。',
    '#pkgconfig': '#pkgconfig libssl — 编译期执行 pkg-config --cflags --libs 并合并进编译标志；不支持反引号执行任意 shell。',
    '#[export]': '#[export("符号名")] 标注顶层普通函数导出为动态库符号（-shared 构建时），符号名可省略缺省为函数名；导出签名受 extern 白名单约束。',
    'voidptr': 'C void * 不透明句柄：可赋值/判空/传 extern，不能解引用、不能算术；char * 等未建模指针一律用它桥接。',
    '&T': '指向 T 的指针（借用）：&$x 取地址、&$arr[i] 取元素地址；只允许局部变量与数组元素；不得存入属性/数组/闭包/返回值。',
    'cfun': 'cfun(T, U): R 单字 C 函数指针（无 env）：实参只收具名函数；?cfun 可空；不参与指针强转。',
    'cStr': 'cStr(string $s): voidptr — 借用字符串内部缓冲；借出缓冲对 C 侧只读。',
    'strFromC': 'strFromC(voidptr $p): string — 从 C 字符串拷贝构造；null 时 panic。'
};
const cTypeDocs: Record<string, string> = {
    'voidptr': 'C void *，不透明句柄；指针族（&T / voidptr / C_ 句柄）之间互赋免转换。',
    '&T': 'C T *，指向白名单类型 T 的指针；借用语义，受生命周期约束。',
    'cfun': 'C 函数指针类型 cfun(参数...): 返回，与 fn(T): R（双字 Callable）严格区分。',
    'C_句柄': 'C_ 开头的类型名（如 C_FILE）引用 C 头结构体：不透明句柄，可传递/判空，不能解引用访问字段。'
};
const preprocessorDocs: Record<string, string> = {
    '#include': '透传 C 头文件（系统头 <...> / 本地头 "..."），原文进入生成 C 源码头部。',
    '#flag': '透传 C 编译/链接标志；支持平台限定（#flag windows -lws2_32）与引号路径（.c 收为附加编译源）。',
    '#if': '编译期条件块，块内仅允许预处理指令；条件限平台/架构与 !/&&/|| 组合。',
    '#elseif': '条件编译分支，可多条。',
    '#else': '条件编译兜底分支，至多一个且在末尾。',
    '#pkgconfig': '执行 pkg-config --cflags --libs <args...> 并合并进编译/链接标志。'
};
const constantDocs: Record<string, { value: string; description: string; category: string }> = {};
const classMethodDocs: never[] = [];

// PHP/C 风格写法不属于 TPHP 语法。保留该表作为接口兼容与文档说明。
export const unsupportedFeatures: Record<string, string> = {
    '<?php': 'TPHP 文件不需要 <?php ?> 包裹，也没有游离代码（01.语法）。',
    'while': 'TPHP 只有 for 一个循环关键字（09.控制流）。',
    'do': 'TPHP 只有 for 一个循环关键字（09.控制流）。',
    'foreach': '数组遍历写作 for ($arr as $k => $v)（09.控制流）。',
    'switch': '分支使用 if / match，没有 switch（09.控制流）。',
    'try': 'TPHP 不引入 try/catch，失败写在签名上：?T / !T + or { }（15.错误处理）。',
    'catch': 'TPHP 不引入 try/catch，失败写在签名上：?T / !T + or { }（15.错误处理）。',
    'throw': '主动 panic 使用 error(msg)（15.错误处理）。',
    'yield': '规范未定义生成器/yield。',
    'trait': '类型声明只有 class / struct / interface / enum（README §四种类型声明）。',
    'echo': '输出使用内置函数 print / println / printf（04.函数）。',
    'global': '变量只能在函数内定义，不存在全局变量（03.变量）。',
    '??': '空值合并不在规范内；可空类型使用 ?T 与判空收窄（14.可空类型）。',
    '??=': '规范只定义 = += -= *= /= %= 六种赋值运算符（16.运算符）。',
    '===': '强类型语言中 == 已是严格比较（16.运算符）。',
    '**': '规范不支持幂运算符，用标准库函数（16.运算符）。',
    '<?=': 'TPHP 没有 PHP 标签。',
    '#include': '预处理指令不在语言规范范围内。'
};

// ============================================================================
// 补全项生成（保持 data 分类标签不变）
// ============================================================================

let completionItems: CompletionItem[] | null = null;

export function getCompletionItems(prefix?: string): CompletionItem[] {
    let all = completionItems;
    if (!all) {
        all = buildCompletionItems();
        completionItems = all;
    }
    if (!prefix) return all;
    const lower = prefix.toLowerCase();
    return all.filter(item => item.label.toLowerCase().startsWith(lower));
}

function buildCompletionItems(): CompletionItem[] {
    let items: CompletionItem[] = [];

    for (let [word, doc] of Object.entries(keywordDocs)) {
        if (doc.category === 'Type' || doc.category === 'Constant') continue;
        items.push({
            label: word,
            kind: CompletionItemKind.Keyword,
            detail: `TinyPHP ${doc.category}`,
            data: 'keyword'
        });
    }

    for (let [word, doc] of Object.entries(keywordDocs)) {
        if (doc.category !== 'Type') continue;
        items.push({
            label: word,
            kind: CompletionItemKind.TypeParameter,
            detail: 'TinyPHP Type',
            data: 'type'
        });
    }

    for (let [name, doc] of Object.entries(functionDocs)) {
        items.push({
            label: name,
            kind: CompletionItemKind.Function,
            detail: doc.signature,
            insertText: doc.params.length > 0 ? `${name}($1)` : `${name}()`,
            insertTextFormat: InsertTextFormat.Snippet,
            data: 'function'
        });
    }

    for (let name of ['null', 'true', 'false', 'TPHP_VERSION']) {
        items.push({
            label: name,
            kind: CompletionItemKind.Constant,
            detail: keywordDocs[name].description,
            data: 'constant'
        });
    }

    items.push(...getSnippetCompletions());
    return items;
}

// 与 snippets/tinyphp.json 保持同一套规范内片段。
function getSnippetCompletions(): CompletionItem[] {
    return [
        { label: 'main', detail: 'function main(): void', insertText: 'function ${1:main}(): void {\n\t${0}\n}' },
        { label: 'function', detail: 'typed function', insertText: 'function ${1:name}(${2:int} \\$${3:value}): ${4:void} {\n\t${0}\n}' },
        { label: 'fn', detail: 'arrow function', insertText: 'fn(${1:int} \\$${2:x}): ${3:int} => ${0:$2}' },
        { label: 'class', detail: 'class declaration', insertText: 'class ${1:ClassName} {\n\t${0}\n}' },
        { label: 'struct', detail: 'struct declaration', insertText: 'struct ${1:Point} {\n\tpublic ${2:f64} \\$${3:x};\n\t${0}\n}' },
        { label: 'interface', detail: 'interface declaration', insertText: 'interface ${1:InterfaceName} {\n\tpublic function ${2:method}(): ${3:void};\n\t${0}\n}' },
        { label: 'enum', detail: 'enum declaration', insertText: 'enum ${1:Color}: ${2|int,string|} {\n\tcase ${3:Red};\n\t${0}\n}' },
        { label: 'if', detail: 'if statement', insertText: 'if (${1:condition}) {\n\t${0}\n}' },
        { label: 'ifelse', detail: 'if / else if / else', insertText: 'if (${1:condition}) {\n\t${2}\n} else if (${3:condition}) {\n\t${4}\n} else {\n\t${0}\n}' },
        { label: 'for', detail: 'for loop', insertText: 'for (\\$${1:i} = 0; \\$${1:i} < ${2:n}; \\$${1:i}++) {\n\t${0}\n}' },
        { label: 'foras', detail: 'for ... as', insertText: 'for (\\$${1:arr} as \\$${2:key} => \\$${3:value}) {\n\t${0}\n}' },
        { label: 'match', detail: 'match expression', insertText: 'match (${1:expr}) {\n\t${2:value} => ${3:result},\n\telse => ${0:fallback},\n}' },
        { label: 'or', detail: 'error fallback', insertText: '${1:expr} or {\n\t${0:fallback}\n}' },
        { label: 'ns', detail: 'namespace', insertText: 'namespace ${1:App\\\\Module};\n\n${0}' },
        { label: 'use', detail: 'use import', insertText: 'use ${1:App\\\\ClassName};${0}' },
        { label: 'usegroup', detail: 'group use', insertText: 'use ${1:App}\\\\{${2:ClassA}, ${3:ClassB}};${0}' },
        { label: 'vdecl', detail: 'typed variable', insertText: '\\$${1:name}:${2:int} = ${0:0};' },
        { label: 'cdecl', detail: 'constant', insertText: 'const ${1:NAME}:${2:int} = ${0:0};' },
        { label: 'cast', detail: 'type cast', insertText: '(${1:int})${0:expr}' },
        { label: 'pipe', detail: 'pipe operator', insertText: '${1:value} |> ${2:func}(${0:##})' }
    ].map(s => ({ ...s, kind: CompletionItemKind.Snippet, insertTextFormat: InsertTextFormat.Snippet }));
}

// ============================================================================
// 文档查询函数（签名保持兼容）
// ============================================================================

export function getFunctionDocumentation(name: string): string | null {
    let doc = functionDocs[name];
    if (!doc) return null;

    let md = `### ${doc.signature}\n\n${doc.description}\n\n`;
    if (doc.params.length > 0) {
        md += '**参数:**\n\n';
        for (let p of doc.params) md += `- \`${p.name}\` — ${p.description}\n`;
    }
    md += `\n**返回值:** \`${doc.returnType}\``;
    return md;
}

export function getKeywordDocumentation(name: string): string | null {
    let doc = keywordDocs[name];
    return doc ? `### \`${name}\`\n\n${doc.description}\n\n*${doc.category}*` : null;
}

export function getTypeDocumentation(name: string): string | null {
    return keywordDocs[name]?.description || null;
}

export function getCInteropDocumentation(name: string): string | null {
    return cInteropDocs[name] || null;
}

export function getCTypeDocumentation(name: string): string | null {
    return cTypeDocs[name] || null;
}

export function getPreprocessorDocumentation(name: string): string | null {
    return preprocessorDocs[name] || null;
}

export function getConstantDocumentation(name: string): string | null {
    const doc = keywordDocs[name];
    if (!doc || doc.category !== 'Constant') return null;
    return `**${name}** — ${doc.description}`;
}

export function getClassMethodDocumentation(_className: string, _methodName: string): string | null {
    return null;
}

export function getAllConstants(): { name: string; value: string; description: string; category: string }[] {
    return [{ name: 'TPHP_VERSION', value: 'compiler version', description: keywordDocs['TPHP_VERSION'].description, category: 'Constant' }];
}

export function getFunctionReturnType(name: string): string | null {
    let doc = functionDocs[name];
    if (!doc) return null;
    let rt = doc.returnType;
    if (!rt || rt === 'void') return null;
    return rt;
}

export function getFunctionSignature(name: string): SignatureInformation | null {
    let doc = functionDocs[name];
    if (!doc) return null;
    let params: ParameterInformation[] = doc.params.map(p => ({
        label: p.name,
        documentation: p.description
    }));
    return { label: doc.signature, documentation: doc.description, parameters: params };
}

// 规范没有 throws 型内置函数；失败通过 ?T / !T 与 or { } 表达。
export function getBuiltinExceptionFunctions(): Set<string> {
    return new Set<string>();
}

export function getBuiltinExceptionMethods(): Map<string, Set<string>> {
    return new Map<string, Set<string>>();
}
