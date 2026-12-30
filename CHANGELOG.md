# Changelog

## [0.2.3] - 2026-12-30

### Changed
- 适配 TinyPHP 0.3.4-dev name-first 声明语法（参数 `$name: type`、成员属性 `$name: type`、成员常量 `[可见性] [const] 名字[:Type]`）
- 参数/成员片段、TextMate 参数与类型标注高亮、LSP 参数解析与 Inlay Hints 全面迁移 name-first
- 代码片段与 LSP 内嵌片段统一支持新式写法，文本修改器规范 `$name: type` / `): type` 冒号空格

### Added
- 内置函数补齐至 13 个：新增 `panic`（含独立片段与悬停说明）、`cAlloc`、`cFree`
- 预定义常量补齐至 8 个：`TPHP_VENDOR`、`TPHP_ROOT`、`TPHP_LIB`、`TPHP_USE`、`PATH_SEP`、`TPHP_OS`、`TPHP_ARCH`（连同 `TPHP_VERSION`），支持补全/悬停/类型推断与高亮
- 参数解析与检查统一收敛为 `tinyphp-parser.ts` 导出纯函数 `parseParamItems` / `checkParamSignatureIssues` / `findParamListRanges`，支持 `fn(...)` / `cfun(...)` 嵌套括号参数类型与属性提升参数

### Fixed
- 移除已废止的旧诊断误报：常量名首字母必须大写（含类常量）、类内 `const` 必须后置（新规范放开为可选、与局部一致）
- 旧式 `type $x` 参数按编译器兼容语义处理：不报缺少类型 Error，改为每参数列表至多一条弃用 Warning
- 参数列表内引用可空、指针作引用、引用默认值、引用与可变组合在 name-first 写法下同样可准确诊断

## [0.2.2] - 2026-12-12

### Added
- 自定义函数/类悬停注解：扫描工作目录与 tinyphp.compilerPath/lib/ 下 .tp 文件的 docblock，hover 兜底显示；格式与内置函数统一（### 签名 / 参数列表 / 返回值）

### Fixed
- fn 类型回调 $fn($buf, $n) 被误判为函数签名、实参误报"参数缺少类型"
- 跨行 docblock 内 ** 加粗被误判为规范外 ** 运算符

## [0.2.1] - 2026-12-07

### Added
- 14 章弱引用 weak<T>：类型高亮（声明/类属性/参数/返回类型），semantic weak→type、泛型参数类名→type；诊断 ?weak<T>、weak<T>[]、weak<内置类型>
- 05 章数字分隔符与进制：1_000 / 0xFF_FF / 0b1010 / 1_000.5 / 3.141_59 全支持（_ 必须夹在两数字之间）；诊断 1_ 结尾与 1__0 连续
- use 导入分色：前缀恒命名空间色，末段按函数/常量/类型分色；分组导入按 function/const 拆分
- 18 章与C互操作：extern fn / voidptr / &T / cfun(...): R / 预处理指令 / #[export] 高亮与补全
- semantic tokens provider（function/type/property/variable/constant）
- 新增 test-tokenize.js：vscode-textmate 真实 tokenize 断言 scope 输出

### Fixed
- 高亮修复系列：插值符、in/!in、instanceof、match else=>、匿名函数体内 return、调用块内类名/new、类常量色、数字分隔符
- instanceof 捕获类名；构造调用不误染函数色；::静态方法不再误染函数色
- vsix 打包瘦身（server/node_modules 排除），7.32MB→1.94MB

## [0.2.0] - 2026-12-04

### Changed
- 语法高亮、补全词表、片段、格式化与诊断全部改为以规范（`TinyPHP/doc/grammar`，01~18 章）为准；移除 PHP 标签、`C->`/`phpc_*` 旧互操作及 PHP 遗留控制流/运算符。
- 文件关联只保留 `.tp`；内置函数词表收敛到规范定义的 10 个（04 章 8 个 + 18 章 `cStr`/`strFromC`）。
- 诊断修正：`?T` / `!T` 合法，`?` 必须紧贴类型，参数类型必填，可变参数与引用参数按规范处理；表达式位取地址 `&$x` 合法（18 章），不再误报调用处 `&`。

### Added
- 18 章与C互操作：`voidptr` / `&T` / `cfun(...): R` / `extern fn` 高亮与补全，`#include` / `#flag` / `#if` / `#elseif` / `#else` / `#pkgconfig` 预处理指令，`#[export]` 导出注解；`C_` 保留前缀与 extern 签名白名单诊断。
- `npm test`：语法结构测试、规范边界诊断测试、按规范 01~18 章组织的逐章检查与真实 LSP inlay hint/诊断验证（共 372 项通过）；`test/regression.tp` 规范内回归样例。
- 类型推导 inlay hint 改为「变量:类型」后置格式；`compile` / `vscode:prepublish` 脚本纳入 server 编译。

## [0.1.1] - 2026-08-08

### Fixed
- 修正 README 构建步骤：原 `npm run compile` 产出的 `out/` 被 `.vscodeignore` 排除，改为显式编译服务端 `tsc -b server/tsconfig.json` 产出 `server/out`
- 补充 Bun 环境下 `npx vsce package` 崩溃的说明与规避方案（`vsce` 内部 `tar` → `duplexify` → `stream-shift` 链在 Bun 运行时不兼容）

## [0.1.0] - Initial Release

### 语法高亮
- 完整 PHP 语法（类、函数、控制流、字符串插值、heredoc/nowdoc，含 HTML/CSS/JS 嵌入）
- TinyPHP 预处理器指令（`#include` / `#callback` / `#flag` / `#import` / `#debug` / `#cstruct`，支持 OS/CC 过滤）
- C 互操作（`C->func()` / `C->CONST` / `C.Type` 类型注解 / `(C.Type) cast` 强制转换 / `phpc_*` 30+ 函数）
- PHP-C 桥接类型（`c_int` / `c_float` / `c_str` / `c_bool` / `php_int` / `php_float` / `php_str`）
- 注解系统（`#[Attribute(p: type)] const NAME = [];` 声明 + `#[Name(args)]` 使用，支持命名空间限定）
- 操作符（`|>` pipe / `?->` nullsafe / `...` spread / `??` coalesce）
- 字面量增强（八进制 `0o777`、下划线分隔 `1_000_000` / `0xFF_FF`）
- 内置类高亮（Generator / Thread / Mutex / CondVar / WaitGroup / Parallel / Resource / File / Exception）

### 诊断
- 30+ 条诊断规则，对齐 TinyPHP GRAMMAR.md 的不支持特性表
- 覆盖：`eval` / `$$var` / `?int` 可空类型 / `clone` / `__call` 等魔术方法 / `Reflection*` / `debug_backtrace` / `include`-`require` / `compact`-`extract` / DNF 交叉类型 / 命名参数 / first-class callable 等
- 大括号不匹配检查、短标签 `<?=` 提醒、`const`/属性无类型 Error
- 未使用变量/常量诊断（`DiagnosticTag.Unnecessary` 灰色删除线标记）

### 智能感知 (IntelliSense)
- 自动补全：关键字、内置函数（~130 个）、C 互操作函数（30+）、C 类型注解（18 个）、预处理指令、代码片段
- 悬停信息：函数文档、关键字说明、C 类型/C互操作函数文档（含开销说明）
- 签名帮助：内置函数参数提示 + 活跃参数高亮
- Inlay Hints：无类型参数/常量/局部变量赋值显示推导类型（含完整表达式推导：算术/字符串连接/比较/逻辑/位操作/三元/match/空合并/管道）
- 文档符号大纲（类、函数、命名空间）
- 跳转到定义（函数、类、变量）

### 代码片段
- 35+ 模板覆盖：类声明、函数、控制流、命名空间、解构、输出
- TinyPHP 独有：Property Hook、Pipe 操作符、Spread、Generator、注解（声明/使用/Export/调用/newInstance）、静态局部变量、error() 函数、Type|Exception 返回类型
- C 互操作片段：`C` / `cint` / `cfloat` / `cstr` / `cvptr` / `phpstrc` / `phpcauto` / `phpcfree` / `phpcassert` / `cast` / `ccast` / `vdecl` / `cdecl`
- 多线程：Thread 类骨架
- 预处理器：全部指令含 OS/CC 选项

### 格式化
- PHP-FIG PER-CS 风格 10 阶段空格规则（紧贴操作符 → 组合操作符 → 二元算术位 → 一元 → instanceof → 三元 → 分隔符 → 关键字压缩 → 函数调用紧贴）
- 字符串/注释保护占位符机制，避免误格式化字面量内容

### 编辑器集成
- 语言配置：括号匹配、自动闭合、缩进规则
- onEnterRules（参考 Intelephense）：`/** */` 自动缩进、`/**`/` * ` 续行、` */` 删除前导 `*`、if/else/for/foreach/while 单行后 outdent
- Middleware 设置同步：合并 VSCode `files.associations` / `files.exclude` 到 LSP 服务端
- Emmet 支持（`tinyphp` → `html`）

### 配置项
- `tinyphp.runtime` / `tinyphp.maxMemory` / `tinyphp.trace.server`
- 分功能开关：`diagnostics` / `completion` / `hover` / `signatureHelp` / `inlayHints.*`
- `tinyphp.files.exclude` / `tinyphp.files.associations`
- Untrusted workspace 限制 `runtime` / `maxMemory`；Virtual workspace 限定仅打开文件
