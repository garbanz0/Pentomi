use oxc_allocator::Allocator;
use oxc_ast::AstKind;
use oxc_ast::ast::{
    BinaryOperator, BindingIdentifier, CallExpression, Declaration, ExportDefaultDeclarationKind,
    Expression, Function, FunctionBody, JSXAttributeItem, JSXAttributeName, JSXAttributeValue,
    JSXElementName, Statement, VariableDeclaration, VariableDeclarationKind,
};
use oxc_parser::Parser;
use oxc_semantic::{Semantic, SemanticBuilder, SymbolId};
use oxc_span::SourceType;
use serde::Serialize;
use std::collections::HashSet;
use std::ops::Range;

#[derive(Debug, PartialEq, Eq)]
pub struct Style {
    pub name: String,
    pub class_name: String,
}

/// An unsupported component is skipped. A broken save invalidates the whole snapshot.
pub fn styles(code: &str, names: &[String]) -> Result<Vec<Style>, String> {
    Ok(scan(code, Target::Record(names))?
        .into_iter()
        .map(|(name, range)| Style {
            name,
            class_name: code[range].to_owned(),
        })
        .collect())
}

/// Resolve the current UTF-8 byte range inside the root className's quotes.
pub fn locate(code: &str, name: &str, shared: bool) -> Result<Range<usize>, String> {
    match scan(code, Target::Restore { name, shared })?.as_slice() {
        [] => Err(format!("Missing or unsupported component {name}")),
        [(_, range)] => Ok(range.clone()),
        _ => Err(format!("Ambiguous component {name}")),
    }
}

enum Target<'a> {
    Record(&'a [String]),
    Restore { name: &'a str, shared: bool },
}

impl Target<'_> {
    fn any(&self, matches: impl Fn(&str) -> bool) -> bool {
        match self {
            Self::Record(names) => names.iter().any(|s| matches(s)),
            Self::Restore { name, .. } => matches(name),
        }
    }
}

struct Component<'a> {
    id: &'a BindingIdentifier<'a>,
    body: &'a FunctionBody<'a>,
    concise: bool,
}

fn single_const<'a>(
    vars: &'a VariableDeclaration<'a>,
) -> Option<(&'a BindingIdentifier<'a>, &'a Expression<'a>)> {
    let [var] = vars.declarations.as_slice() else {
        return None;
    };
    if vars.kind != VariableDeclarationKind::Const {
        return None;
    }
    Some((
        var.id.get_binding_identifier()?,
        var.init.as_ref()?.without_parentheses(),
    ))
}

// Keep the same component boundary for declarations and named arrow functions.
fn component<'a>(statement: &'a Statement<'a>) -> Option<Component<'a>> {
    let declaration = match statement {
        Statement::ExportNamedDeclaration(export) => export.declaration.as_ref()?,
        Statement::ExportDefaultDeclaration(export) => {
            let ExportDefaultDeclarationKind::FunctionDeclaration(f) = &export.declaration else {
                return None;
            };
            return function_component(f);
        }
        other => other.as_declaration()?,
    };
    match declaration {
        Declaration::FunctionDeclaration(f) => function_component(f),
        Declaration::VariableDeclaration(vars) => {
            let (id, Expression::ArrowFunctionExpression(arrow)) = single_const(vars)? else {
                return None;
            };
            (!arrow.r#async).then_some(Component {
                id,
                body: &arrow.body,
                concise: arrow.expression,
            })
        }
        _ => None,
    }
}

fn function_component<'a>(f: &'a Function<'a>) -> Option<Component<'a>> {
    if f.r#async || f.generator {
        return None;
    }
    Some(Component {
        id: f.id.as_ref()?,
        body: f.body.as_ref()?,
        concise: false,
    })
}

// Keep parsing, binding checks and component boundaries identical for scans
// of historical source and the live recorder.
fn visit_components(
    code: &str,
    mut visit: impl FnMut(Component<'_>, &Semantic<'_>, bool) -> Result<(), String>,
) -> Result<(), String> {
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, code, SourceType::tsx()).parse();
    if !parsed.errors.is_empty() || parsed.panicked {
        return Err("Invalid TSX syntax".into());
    }
    // Oxc defers some syntax checks to semantic analysis.
    let checked = SemanticBuilder::new()
        .with_check_syntax_error(true)
        .build(&parsed.program);
    if !checked.errors.is_empty() {
        return Err("Invalid TSX declarations".into());
    }

    let scopes = checked.semantic.scoping();
    for statement in &parsed.program.body {
        let Some(component) = component(statement) else {
            continue;
        };
        let id = component.id;
        let name = id.name.as_str();
        if !name.starts_with(|c: char| c.is_ascii_uppercase()) || !name.is_ascii() {
            continue;
        }
        // TypeScript permits declaration merging. Two runtime definitions cannot
        // share a component history, even if only one has a supported root.
        let declarations = scopes.symbol_redeclarations(id.symbol_id());
        let redeclared = declarations
            .iter()
            .filter(|d| d.flags.is_value())
            .nth(1)
            .is_some();
        visit(component, &checked.semantic, redeclared)?;
    }
    Ok(())
}

fn scan(code: &str, target: Target<'_>) -> Result<Vec<(String, Range<usize>)>, String> {
    let mut found = Vec::new();
    visit_components(code, |component, semantic, redeclared| {
        let id = component.id;
        let name = id.name.as_str();
        if !target.any(|key| key.split('#').next() == Some(name)) {
            return Ok(());
        }
        if redeclared {
            return Err(format!("Ambiguous component {name}"));
        }
        if let Target::Restore { shared, .. } = target {
            check_uses(semantic, id.symbol_id(), name, shared)?;
        }
        match dom_root(&component).and_then(|root| class_ranges(&root, code, semantic)) {
            Ok(ranges) => found.extend(
                ranges
                    .into_iter()
                    .filter(|(key, _)| target.any(|n| n == key)),
            ),
            Err(reason) if matches!(target, Target::Restore { .. }) => {
                return Err(format!("{name} {reason}"));
            }
            Err(_) => {}
        }
        Ok(())
    })?;
    Ok(found)
}

#[derive(Default, Serialize)]
pub struct Analysis {
    styles: Vec<AnalyzedStyle>,
    unsupported: usize,
    ambiguous: usize,
    invalid: bool,
}

impl Analysis {
    pub fn invalid() -> Self {
        Self {
            invalid: true,
            ..Self::default()
        }
    }
}

#[derive(Serialize)]
struct AnalyzedStyle {
    key: String,
    tag: String,
    value: String,
    quote: char,
}

/// A recoverable style must pass the shared restore checks even when a
/// component would qualify for recording alone. Skip unsafe siblings locally.
pub fn analyze(code: &str) -> Analysis {
    let mut result = Analysis::default();
    let mut ambiguous = HashSet::new();
    let parsed = visit_components(code, |component, semantic, redeclared| {
        let Ok(root) = dom_root(&component) else {
            return Ok(());
        };
        // Only count styled DOM roots. Ordinary utility functions, wrappers
        // and components with no root className aren't rejected designs.
        if !root
            .attributes
            .iter()
            .filter_map(JSXAttributeItem::as_attribute)
            .any(|attr| attr.is_identifier("className"))
        {
            return Ok(());
        }
        let id = component.id.symbol_id();
        if redeclared || check_uses(semantic, id, root.name, true).is_err() {
            ambiguous.insert(id);
        } else if let Ok(ranges) = class_ranges(&root, code, semantic) {
            for (key, range) in ranges {
                result.styles.push(AnalyzedStyle {
                    key,
                    tag: root.tag.to_owned(),
                    quote: code.as_bytes()[range.start - 1] as char,
                    value: code[range].to_owned(),
                });
            }
        } else {
            result.unsupported += 1;
        }
        Ok(())
    });
    if parsed.is_err() {
        return Analysis::invalid();
    }
    result.ambiguous = ambiguous.len();
    result
}

// Count references to this binding, ignoring shadowed names and closing tags.
// A single JSX site can still render repeatedly, so the inspector checks the DOM too.
fn check_uses(
    semantic: &Semantic<'_>,
    symbol: SymbolId,
    name: &str,
    shared: bool,
) -> Result<(), String> {
    let mut seen = false;
    for reference in semantic.symbol_references(symbol) {
        if !reference.is_value() || reference.flags().is_value_as_type() {
            continue;
        }
        match semantic.nodes().parent_kind(reference.node_id()) {
            AstKind::JSXClosingElement(_) => continue,
            // A separate export of the binding leaves the root definition intact,
            // just like an inline 'export const Button = ...' declaration.
            AstKind::ExportDefaultDeclaration(_) | AstKind::ExportSpecifier(_) if shared => {
                continue;
            }
            AstKind::JSXOpeningElement(_) if shared || !seen => seen = true,
            AstKind::JSXOpeningElement(_) => {
                return Err(format!("{name} has multiple JSX instances"));
            }
            _ => return Err(format!("Ambiguous use of {name} outside a direct JSX tag")),
        }
    }
    Ok(())
}

const LITERAL: &str = "needs a literal className or a supported conditional on its root";

// A conditional may sit in a local constant, including one passed to a
// helper. Prove that editing it cannot affect any other expression.
fn local_style<'a>(
    value: &'a Expression<'a>,
    setup: &'a [Statement<'a>],
    semantic: &Semantic<'a>,
) -> Result<&'a Expression<'a>, &'static str> {
    let Expression::Identifier(local) = value else {
        return Ok(value);
    };
    let reference = semantic.scoping().get_reference(local.reference_id());
    let symbol = reference.symbol_id().ok_or(LITERAL)?;
    if semantic.symbol_references(symbol).count() != 1 {
        return Err("uses the style variable outside the root className");
    }
    setup
        .iter()
        .find_map(|stmt| {
            let Statement::VariableDeclaration(vars) = stmt else {
                return None;
            };
            let (id, init) = single_const(vars)?;
            (id.symbol_id() == symbol).then_some(init)
        })
        .ok_or(LITERAL)
}

// Resolve the callee to its real import, rejecting shadowed names, wrappers
// and type-only imports. The spelling of a local alias is immaterial.
fn class_helper(call: &CallExpression<'_>, semantic: &Semantic<'_>) -> Option<&'static str> {
    if call.optional || call.type_arguments.is_some() {
        return None;
    }
    let Expression::Identifier(id) = call.callee.without_parentheses() else {
        return None;
    };
    let scopes = semantic.scoping();
    let symbol = scopes.get_reference(id.reference_id()).symbol_id()?;
    let declaration = scopes.symbol_declaration(symbol);
    let nodes = semantic.nodes();
    let AstKind::ImportDeclaration(import) = nodes.parent_kind(declaration) else {
        return None;
    };
    if import.import_kind.is_type() {
        return None;
    }
    let module = match import.source.value.as_str() {
        "clsx" => "clsx",
        "classnames" => "classnames",
        _ => return None,
    };
    match nodes.kind(declaration) {
        AstKind::ImportDefaultSpecifier(_) => Some(module),
        AstKind::ImportSpecifier(spec) if !spec.import_kind.is_type() => {
            let name = spec.imported.name();
            (name == "default" || (module == "clsx" && name == "clsx")).then_some(module)
        }
        _ => None,
    }
}

struct DomRoot<'a> {
    name: &'a str,
    tag: &'a str,
    attributes: &'a [JSXAttributeItem<'a>],
    setup: &'a [Statement<'a>],
}

const ROOT: &str = "must directly return one intrinsic JSX root";

/// Keep the accepted roots in sync with packages/vite-plugin/src/mark.ts.
fn dom_root<'a>(component: &Component<'a>) -> Result<DomRoot<'a>, &'static str> {
    let (last, setup) = component.body.statements.split_last().ok_or(ROOT)?;
    let expression = match last {
        Statement::ExpressionStatement(stmt) if component.concise => &stmt.expression,
        Statement::ReturnStatement(ret) => ret.argument.as_ref().ok_or(ROOT)?,
        _ => return Err(ROOT),
    };
    let Expression::JSXElement(root) = expression.without_parentheses() else {
        return Err(ROOT);
    };
    let JSXElementName::Identifier(tag) = &root.opening_element.name else {
        return Err(ROOT);
    };
    if !tag.name.starts_with(|c: char| c.is_ascii_lowercase()) {
        return Err(ROOT);
    }
    Ok(DomRoot {
        name: component.id.name.as_str(),
        tag: tag.name.as_str(),
        attributes: &root.opening_element.attributes,
        setup,
    })
}

fn class_ranges(
    root: &DomRoot<'_>,
    code: &str,
    semantic: &Semantic<'_>,
) -> Result<Vec<(String, Range<usize>)>, &'static str> {
    let name = root.name;
    let setup = root.setup;
    if !setup.iter().all(|stmt| {
        matches!(
            stmt,
            Statement::VariableDeclaration(_) | Statement::ExpressionStatement(_)
        )
    }) {
        return Err(ROOT);
    }
    let mut classes = None;
    for item in root.attributes {
        let JSXAttributeItem::Attribute(attr) = item else {
            return Err("has spread props on its root");
        };
        let JSXAttributeName::Identifier(key) = &attr.name else {
            return Err("has a namespaced root attribute");
        };
        match key.name.as_str() {
            "className" if classes.is_some() => {
                return Err("has multiple root className attributes");
            }
            "className" => {
                classes = Some(attr.value.as_ref().ok_or(LITERAL)?);
            }
            key if key.starts_with("data-pentomi-") => return Err("already has a Pentomi marker"),
            _ => {}
        }
    }
    match classes.ok_or(LITERAL)? {
        JSXAttributeValue::StringLiteral(value) => {
            // Oxc includes both quotes. Keep JSX entities and whitespace byte-for-byte.
            let range = value.span.start as usize + 1..value.span.end as usize - 1;
            Ok(vec![(name.to_owned(), range)])
        }
        JSXAttributeValue::ExpressionContainer(container) => {
            let value = container
                .expression
                .as_expression()
                .ok_or(LITERAL)?
                .without_parentheses();
            let mut condition = local_style(value, setup, semantic)?;
            let mut suffix = String::new();
            if let Expression::CallExpression(call) = condition {
                let helper = class_helper(call, semantic).ok_or(LITERAL)?;
                let mut choice = None;
                for (index, arg) in call.arguments.iter().enumerate() {
                    let arg = arg.as_expression().ok_or(LITERAL)?.without_parentheses();
                    if string_range(arg, code).is_some() {
                        continue;
                    }
                    if choice.is_some() {
                        return Err("needs exactly one conditional helper argument");
                    }
                    choice = Some((index, local_style(arg, setup, semantic)?));
                }
                let (index, branch) = choice.ok_or(LITERAL)?;
                condition = branch;
                suffix = format!("#{helper}.{index}");
            }
            let Expression::ConditionalExpression(branches) = condition else {
                return Err(LITERAL);
            };
            let test =
                test_key(&branches.test, code).ok_or("has an unsupported className condition")?;
            let yes = string_range(&branches.consequent, code).ok_or(LITERAL)?;
            let no = string_range(&branches.alternate, code).ok_or(LITERAL)?;
            if code[yes.clone()] == code[no.clone()] {
                return Err("needs two distinct conditional styles");
            }
            Ok(vec![
                (format!("{name}#{test}#1{suffix}"), yes),
                (format!("{name}#{test}#0{suffix}"), no),
            ])
        }
        _ => Err(LITERAL),
    }
}

// Keep raw JavaScript strings and JSX literals separate. Escapes require a
// different encoder and are intentionally ineligible for branch restoration.
fn string_range(expr: &Expression<'_>, code: &str) -> Option<Range<usize>> {
    let Expression::StringLiteral(value) = expr.without_parentheses() else {
        return None;
    };
    let range = value.span.start as usize + 1..value.span.end as usize - 1;
    (!code[range.clone()].contains('\\')).then_some(range)
}

// This key is also generated by the Vite transform. Include the condition so
// that switching the variant or the operator cannot silently reuse old styles.
fn test_key(test: &Expression<'_>, code: &str) -> Option<String> {
    let mut test = test.without_parentheses();
    let mut suffix = String::new();
    if let Expression::BinaryExpression(binary) = test {
        let operator = match binary.operator {
            BinaryOperator::StrictEquality => "=",
            BinaryOperator::StrictInequality => "!=",
            _ => return None,
        };
        let value = &code[string_range(&binary.right, code)?];
        if value.is_empty()
            || !value
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        {
            return None;
        }
        suffix = format!("{operator}{value}");
        test = binary.left.without_parentheses();
    }
    let key = match test {
        Expression::Identifier(id) => id.name.as_str().to_owned(),
        Expression::StaticMemberExpression(member) if !member.optional => {
            let Expression::Identifier(obj) = member.object.without_parentheses() else {
                return None;
            };
            format!("{}.{}", obj.name, member.property.name)
        }
        _ => return None,
    };
    key.is_ascii().then(|| key + &suffix)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn locate(code: &str, name: &str) -> Result<Range<usize>, String> {
        super::locate(code, name, false)
    }

    #[test]
    fn analysis_uses_the_same_keys_and_bytes_as_shared_restore() {
        let code = r#"
            import { clsx as cn } from 'clsx'
            const Button = (p) => {
                const color = p.kind !== 'alt' ? 'bright' : "muted"
                return <button className={cn("base", color, "new")} />
            }
            const Card = () => <article className='[&>*]:flex  &amp; 🎧'/>
            export default Card
            const list = <><Button/><Button/></>
        "#;
        let result = analyze(code);
        assert!(!result.invalid);
        assert_eq!((result.unsupported, result.ambiguous), (0, 0));
        let expected = [
            ("Button#p.kind!=alt#1#clsx.1", "button", "bright", '\''),
            ("Button#p.kind!=alt#0#clsx.1", "button", "muted", '"'),
            ("Card", "article", "[&>*]:flex  &amp; 🎧", '\''),
        ];
        assert_eq!(result.styles.len(), expected.len());
        for (style, (key, tag, value, quote)) in result.styles.iter().zip(expected) {
            assert_eq!(style.key, key);
            assert_eq!(style.tag, tag);
            assert_eq!(style.value, value);
            assert_eq!(style.quote, quote);
            assert_eq!(style.value, &code[super::locate(code, key, true).unwrap()]);
        }
    }

    #[test]
    fn analysis_counts_unsafe_roots_once_and_keeps_safe_siblings() {
        let code = r#"
            function Duplicate() { return <span className="one"/> }
            function Duplicate() { return <span className="two"/> }
            const AliasTarget = () => <i className="ambiguous"/>
            const Alias = AliasTarget
            const Dynamic = (props) => <div className={props.classes}/>
            function Early() { if (off) return null; return <a className="link"/> }
            const Wrapper = () => <div><span className="nested"/></div>
            const Utility = () => 42
            const Safe = () => <img className="art"/>
        "#;
        let result = analyze(code);
        assert!(!result.invalid);
        assert_eq!((result.unsupported, result.ambiguous), (2, 2));
        assert_eq!(result.styles.len(), 1);
        assert_eq!(result.styles[0].key, "Safe");
    }

    #[test]
    fn finds_the_two_player_roots_without_recording_the_nested_icon() {
        let code = include_str!("../../../apps/playground/src/Player.tsx");
        let found = styles(code, &["PlayButton".into(), "AlbumArt".into()]).unwrap();
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].name, "PlayButton");
        assert!(found[0].class_name.contains("grid"));
        assert!(!found[0].class_name.contains("ml-1"));
        assert_eq!(found[1].name, "AlbumArt");
        assert!(found[1].class_name.contains("object-cover"));
        for style in found {
            let range = locate(code, &style.name).unwrap();
            assert_eq!(&code[range], style.class_name);
        }
    }

    #[test]
    fn keeps_the_literal_from_each_allowed_top_level_export() {
        let code = r#"
            // 🎧 <button className="comment" />
            export default function PlayButton() {
                const icon = <span className="icon" />
                return ((<button className='[&>*]:flex  &amp; text-ß'>{icon}</button>))
            }
            export function AlbumArt() { return <img className="" /> }
            function Other() {
                function Inner() { return <div className="nested" /> }
            }
            function Unlisted() { return <input className="example" /> }
        "#;
        let names = ["PlayButton".into(), "AlbumArt".into(), "Inner".into()];
        let found = styles(code, &names).unwrap();
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].class_name, "[&>*]:flex  &amp; text-ß");
        assert_eq!(found[1].class_name, "");
        assert!(locate(code, "AlbumArt").unwrap().is_empty());
        assert!(locate(code, "Inner").is_err());
    }

    #[test]
    fn locates_only_the_root_literal_bytes_among_identical_values() {
        let raw = "  [&>*]:flex\r\n &amp; text-ß  ";
        let prefix = format!(
            "\u{feff}/* 🎧 <button className='{raw}' /> */\r\n\
             export default function PlayButton() {{\r\n\
             const icon = <i className='{raw}' />\r\n\
             return ((<button /* ✓ */ className = '"
        );
        let code = format!("{prefix}{raw}'>{{icon}}</button>))\r\n}}");
        let range = locate(&code, "PlayButton").unwrap();
        assert_eq!(range, prefix.len()..prefix.len() + raw.len());
        assert_eq!(
            styles(&code, &["PlayButton".into()]).unwrap()[0].class_name,
            raw
        );
    }

    #[test]
    fn counts_bound_jsx_uses_and_refuses_aliases_without_disabling_recording() {
        let code = r#"
            function PlayButton() { return <button className="x" /> }
            type Button = typeof PlayButton
            function Other(PlayButton: Button) { return <PlayButton /> }
            const player = <PlayButton>Text</PlayButton>
        "#;
        assert_eq!(&code[locate(code, "PlayButton").unwrap()], "x");
        let alias_only = code.replace("<PlayButton>Text</PlayButton>", "PlayButton");
        assert!(
            locate(&alias_only, "PlayButton")
                .unwrap_err()
                .contains("Ambiguous")
        );
        for usage in [
            "const copy = <PlayButton />",
            "const Alias = PlayButton; const copy = <Alias />",
            "const copy = createElement(PlayButton)",
            "const copy = <PlayButton.Sub />",
        ] {
            let repeated = format!("{code}\n{usage}");
            assert!(locate(&repeated, "PlayButton").is_err(), "{usage}");
            assert_eq!(styles(&repeated, &["PlayButton".into()]).unwrap().len(), 1);
        }
    }

    #[test]
    fn unsupported_components_do_not_hide_valid_siblings() {
        for body in [
            r#"return <button className={styles} />"#,
            r#"return <button className={"x"} />"#,
            r#"return <button className />"#,
            r#"return <button className="x" {...props} />"#,
            r#"return <button {...props} className="x" />"#,
            r#"return <button className="x" className="y" />"#,
            r#"return <button className="x" data-pentomi-file="existing" />"#,
            r#"return <button><span className="x" /></button>"#,
            r#"return <Button className="x" />"#,
            r#"return <><button className="x" /></>"#,
            r#"if (hidden) return null; return <button className="x" />"#,
        ] {
            let code = format!(
                r#"function PlayButton() {{ {body} }}
                   function AlbumArt() {{ return <img className="art" /> }}"#
            );
            let found = styles(&code, &["PlayButton".into(), "AlbumArt".into()]).unwrap();
            assert_eq!(found.len(), 1, "{body}");
            assert_eq!(found[0].name, "AlbumArt");
            assert!(locate(&code, "PlayButton").is_err(), "{body}");
            assert_eq!(&code[locate(&code, "AlbumArt").unwrap()], "art");
        }
    }

    #[test]
    fn branches_keep_distinct_keys_and_exact_byte_ranges() {
        let code = r##"
            // 🟨 The same literal appears in a comment: 'primary'
            export function Action({variant = 'primary'}: {variant: string}) {
                const style = variant === 'primary' ? 'btn [&>*]:flex' : 'btn outline'
                return <a className={style} href="#top">Go</a>
            }
            export const Badge = (p: Props) =>
                (<span className={p.kind !== "soft-2" ? "strong" : "soft"} />)
            const Flag = (props: Props) => {
                return <i className={props.on ? 'yes' : 'no'} />
            }
            const Card = () => <div className="panel"/>
        "##;
        let expected = [
            ("Action#variant=primary#1", "btn [&>*]:flex"),
            ("Action#variant=primary#0", "btn outline"),
            ("Badge#p.kind!=soft-2#1", "strong"),
            ("Badge#p.kind!=soft-2#0", "soft"),
            ("Flag#props.on#1", "yes"),
            ("Flag#props.on#0", "no"),
            ("Card", "panel"),
        ];
        let keys = expected.map(|(name, _)| name.to_owned());
        let found = styles(code, &keys).unwrap();
        assert_eq!(found.len(), expected.len());
        for ((name, class), style) in expected.into_iter().zip(found) {
            assert_eq!(name, style.name);
            assert_eq!(class, style.class_name);
            assert_eq!(&code[locate(code, name).unwrap()], class);
        }
        let key = "Action#variant=primary#1";
        assert_eq!(styles(code, &[key.into()]).unwrap().len(), 1);
        assert!(locate(code, "Action").is_err());
        assert!(locate(&code.replace("===", "!=="), key).is_err());
        assert!(locate(&code.replace("primary", "secondary"), key).is_err());
    }

    #[test]
    fn unsupported_or_reused_conditionals_cannot_be_recorded_or_patched() {
        let key = "Action#enabled#1";
        for body in [
            "const s = enabled ? 'y' : 'n'; return <a className={s} title={s}/>",
            "const s = enabled ? 'y' : 'n'; use(s); return <a className={s}/>",
            "let s = enabled ? 'y' : 'n'; return <a className={s}/>",
            "return <a className={enabled ? 'a' : 'a'}/>",
            "return <a className={enabled ? 'a' : variable}/>",
            "return <a className={enabled ? 'a' : other ? 'b' : 'c'}/>",
            r"return <a className={enabled ? 'a\n' : 'b'}/>",
        ] {
            let code = format!("function Action(enabled: boolean) {{ {body} }}");
            assert!(styles(&code, &[key.into()]).unwrap().is_empty(), "{body}");
            assert!(locate(&code, key).is_err(), "{body}");
        }
    }

    #[test]
    fn class_helpers_track_only_the_conditional_argument() {
        let code = r#"
            import { clsx as cn } from 'clsx'
            import cx from 'classnames'
            import classes from 'clsx'
            const Button = ({ active }) =>
                <button className={cn("flex", active ? 'yes' : 'no', "p-4")} />
            const Link = (p) => {
                const style = cx('p-2', '', (p.variant === "main" ? "x" : ""), "ml-auto")
                return <a className={style} />
            }
            function Tag({ active }) {
                const size = active ? 'p-2' : 'p-4'
                return <span className={classes(size, 'tag')} />
            }
        "#;
        let expected = [
            ("Button#active#1#clsx.1", "yes"),
            ("Button#active#0#clsx.1", "no"),
            ("Link#p.variant=main#1#classnames.2", "x"),
            ("Link#p.variant=main#0#classnames.2", ""),
            ("Tag#active#1#clsx.0", "p-2"),
            ("Tag#active#0#clsx.0", "p-4"),
        ];
        let keys = expected.map(|(name, _)| name.to_owned());
        let found = styles(code, &keys).unwrap();
        assert_eq!(found.len(), expected.len());
        for ((key, class), style) in expected.into_iter().zip(found) {
            assert_eq!(key, style.name);
            assert_eq!(class, style.class_name);
            assert_eq!(&code[locate(code, key).unwrap()], class);
        }
        for key in [
            "Button#active#1",
            "Button#active#1#classnames.1",
            "Button#active#1#clsx.0",
        ] {
            assert!(locate(code, key).is_err());
        }
    }

    #[test]
    fn ambiguous_or_dynamic_helper_calls_are_ineligible() {
        let code = r#"import cn from 'clsx'
            function Button({active}) {
                return <button className={cn("flex", active ? 'a' : 'b')} />
            }"#;
        let key = "Button#active#1#clsx.1";
        assert!(locate(code, key).is_ok());
        for unsupported in [
            code.replace("from 'clsx'", "from 'utility'"),
            code.replace("import cn", "import type cn"),
            code.replace("import cn", "import {unknown as cn}"),
            code.replace(
                "import cn from 'clsx'",
                "function cn(...x) { return x.join(' ') }",
            ),
            code.replace("{active}", "{active, cn}"),
            code.replace("return <", "const cn = merge; return <"),
            code.replace("cn(", "cn?.("),
            code.replace("cn(", "cn.call("),
            code.replace("\"flex\"", "base"),
            code.replace("\"flex\"", "...rest"),
            code.replace("\"flex\"", "wide ? 'w-6' : 'w-4'"),
            code.replace("'b')", "'b', props.className)"),
            code.replace("'b')", "'b', 'c\\td')"),
            code.replace(
                "return <",
                "const value = active ? 'a' : 'b'; log(value); return <",
            )
            .replace("cn(\"flex\", active ? 'a' : 'b')", "cn(\"flex\", value)"),
        ] {
            assert!(
                styles(&unsupported, &[key.into()]).unwrap().is_empty(),
                "{unsupported}"
            );
            assert!(locate(&unsupported, key).is_err(), "{unsupported}");
        }
    }

    #[test]
    fn shared_definition_accepts_direct_jsx_uses_but_rejects_aliases() {
        let code = r#"const Badge = () => <span className="a"/>
                       const list = <><Badge/><Badge/></>"#;
        assert!(locate(code, "Badge").is_err());
        assert_eq!(&code[super::locate(code, "Badge", true).unwrap()], "a");
        for export in ["export default Badge", "export { Badge }"] {
            let exported = format!("{code}\n{export}");
            assert_eq!(
                &exported[super::locate(&exported, "Badge", true).unwrap()],
                "a"
            );
        }
        for extra in [
            "const Alias = Badge",
            "const b = Badge()",
            "const x = <Badge.Item />",
        ] {
            assert!(super::locate(&format!("{code}\n{extra}"), "Badge", true).is_err());
        }
    }

    #[test]
    fn malformed_or_ambiguous_saves_produce_no_snapshot() {
        let component = r#"function PlayButton() { return <button className="x" /> }"#;
        let names = ["PlayButton".into()];
        assert!(locate(component, "Missing").is_err());
        for invalid in [
            "const unfinished =",
            component,
            "const PlayButton = 1",
            "function PlayButton() { return null }",
        ] {
            let code = format!("{component}\n{invalid}");
            assert!(styles(&code, &names).is_err(), "{invalid}");
            assert!(locate(&code, "PlayButton").is_err(), "{invalid}");
        }
    }
}
