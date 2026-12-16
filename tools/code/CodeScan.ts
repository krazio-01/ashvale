import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { ESLint } from "eslint";
import ts from "typescript";
import { ascending, median } from "@/lib/helpers";
import { PipelineCommand } from "../pipeline";
import { SOURCE_ROOT, TOOLS_ROOT, listSourceFiles, parseSourceFile } from "./SourceFiles";

const SIMILARITY_THRESHOLD = 0.5;
const MINIMUM_SHINGLES = 2;
const FNV_OFFSET_BASIS = 2166136261;
const FNV_PRIME = 16777619;
const LINE_CAP = { code: 1200, data: 1700 };
const IGNORED_NUMBERS = [0, 1, 2, -1];
const MAGIC_NUMBER_RULE = "no-magic-numbers";
const CONSTANTS_FOLDER = `${SOURCE_ROOT}/constants/`;
const STRINGS_FILE = `${SOURCE_ROOT}/constants/strings.ts`;
const FRAMEWORK_FOLDER = `${SOURCE_ROOT}/app/`;
const TSCONFIG_FILE = "tsconfig.json";
const AREA_DEPTH = 2;
const AREA_LEADERS = 5;
const TOP_GROUPS = 15;
const ROW_TEXT_WIDTH = 80;
const GLSL_WORDS = /\b(?:vec[234]|mat[234]|float|uniform|varying|gl_[A-Za-z]+)\b/;
const NUMBER_IN_TEXT = /(?<![\w.])(?:\d+\.\d*|\.\d+|\d+)(?:e[+-]?\d+)?(?![\w.])/gi;
const LINT_DIRECTIVE = /eslint-disable|@ts-(?:ignore|expect-error|nocheck)/;
const ERROR_CLASS_NAME = /Error$/;
const IDENTIFIER_LABEL = "identifier";
const NUMBER_LABEL = "number";
const TEXT_LABEL = "text";
const RULE_SECTIONS: readonly [RuleSectionKey, string][] = [
    ["comment", "comments"],
    ["assertion", "type assertions (as)"],
    ["directive", "lint and type directives"],
    ["errorMessage", "error messages typed inline"],
    ["jsxText", "text typed in JSX"],
];

type RuleSectionKey = "comment" | "assertion" | "directive" | "errorMessage" | "jsxText";

interface IProjectFile {
    path: string;
    text: string;
    lines: string[];
    sourceFile: ts.SourceFile;
    area: string;
    inScope: boolean;
}

interface IProject {
    files: readonly IProjectFile[];
    filesByPath: ReadonlyMap<string, IProjectFile>;
    compilerOptions: ts.CompilerOptions;
}

interface IScanRow {
    file: string;
    line: number;
    text: string;
    area: string;
    inScope: boolean;
    group?: number;
}

interface IReportSection {
    name: string;
    rows: IScanRow[];
    note?: string;
}

interface IUnitNode {
    node: ts.Node;
    name: string;
    nameNode: ts.Node | undefined;
}

interface IDraftUnit {
    file: IProjectFile;
    name: string;
    line: number;
    tokens: number[];
    statementLengths: number[];
}

interface IUnit {
    file: IProjectFile;
    name: string;
    line: number;
    tokenCount: number;
    shingles: number[];
}

interface ISimilarPair {
    first: number;
    second: number;
    overlap: number;
}

interface IUnitGroup {
    members: Set<number>;
    lowestOverlap: number;
    highestOverlap: number;
    duplicatedTokens: number;
}

interface IExport {
    name: string;
    line: number;
}

interface IImportGraph {
    valueEdges: Map<string, Set<string>>;
    usedNames: Map<string, Set<string>>;
    usedWhole: Set<string>;
}

interface IFolderEdge {
    count: number;
    file: IProjectFile;
}

interface ITarjanNode {
    index: number;
    low: number;
    onStack: boolean;
}

abstract class ScanReport {
    abstract sectionsOf(project: IProject): Promise<IReportSection[]>;
}

class SimilarFunctionsReport extends ScanReport {
    async sectionsOf(project: IProject): Promise<IReportSection[]> {
        const { units, shingleLength } = unitsOf(project.files);
        const pairs = similarPairsOf(units);
        return [
            {
                name: "similar functions",
                rows: similarRowsOf(units, groupsOf(units, pairs)),
                note: `${units.length} functions compared, shingle length ${shingleLength} tokens, ${pairs.length} similar pairs; ranked by duplicated tokens`,
            },
        ];
    }
}

class NumbersReport extends ScanReport {
    async sectionsOf(project: IProject): Promise<IReportSection[]> {
        return [
            { name: "bare numbers in code", rows: await bareNumberRowsOf(project.files) },
            { name: "numbers in shader text", rows: project.files.flatMap(shaderNumberRowsOf) },
            {
                name: "values repeated across constants",
                rows: repeatedConstantRowsOf(project.files),
            },
        ];
    }
}

class StructureReport extends ScanReport {
    async sectionsOf(project: IProject): Promise<IReportSection[]> {
        const graph = importGraphOf(project);
        const ruleRows = ruleRowsOf(project.files);
        return [
            { name: "files over the size cap", rows: project.files.flatMap(sizeCapRowsOf) },
            { name: "import cycles between files", rows: fileCycleRowsOf(project, graph) },
            {
                name: "import cycles between folders",
                rows: folderCycleRowsOf(project, graph),
            },
            {
                name: "exports nothing imports",
                rows: project.files.flatMap((file) => unusedExportRowsOf(file, graph)),
            },
            { name: "barrel files", rows: project.files.flatMap(barrelRowsOf) },
            ...RULE_SECTIONS.map(([key, name]) => ({ name, rows: ruleRows[key] })),
        ];
    }
}

export class CodeScanner extends PipelineCommand {
    readonly usage =
        "[--since <ref>] [--only <prefix,...>] [--roots <dir,...>] [--report <name,...>] [--out <dir>]";
    readonly summary =
        "scan src and tools for near-copy functions, bare numbers and structure problems; --since marks files changed since a branch point, --out writes the full lists";

    async run(args: readonly string[]): Promise<void> {
        const { values } = parseArgs({
            args: [...args],
            options: {
                since: { type: "string" },
                only: { type: "string" },
                roots: { type: "string" },
                report: { type: "string" },
                out: { type: "string" },
            },
        });
        const project = loadProject(
            values.roots?.split(",") ?? [SOURCE_ROOT, TOOLS_ROOT],
            values.since ? changedFilesSince(values.since) : null
        );
        const prefixes = values.only?.split(",");
        const scopeCount = project.files.filter((file) => file.inScope).length;
        console.log(`scanned ${project.files.length} files, ${scopeCount} in scope`);

        for (const name of values.report?.split(",") ?? [...REPORT_FACTORIES.keys()]) {
            const create = REPORT_FACTORIES.get(name);
            if (!create)
                throw new Error(
                    `unknown report "${name}"; reports: ${[...REPORT_FACTORIES.keys()].join(", ")}`
                );
            const sections = (await create().sectionsOf(project)).map((section) => ({
                ...section,
                rows: keepOnly(section.rows, prefixes),
            }));
            console.log(`\n== ${name}`);
            sections.forEach(printSection);
            if (values.out) {
                fs.mkdirSync(values.out, { recursive: true });
                fs.writeFileSync(path.join(values.out, `${name}.md`), markdownOf(name, sections));
            }
        }
    }
}

const changedFilesSince = (reference: string): Set<string> => {
    const gitLines = (args: readonly string[]): string[] =>
        execFileSync("git", args, { encoding: "utf8" }).split("\n").filter(Boolean);
    const [base] = gitLines(["merge-base", reference, "HEAD"]);
    return new Set([
        ...gitLines(["diff", "--name-only", base]),
        ...gitLines(["ls-files", "--others", "--exclude-standard"]),
    ]);
};

const compilerOptionsOf = (): ts.CompilerOptions => {
    const { config, error } = ts.readConfigFile(TSCONFIG_FILE, ts.sys.readFile);
    if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));
    return ts.parseJsonConfigFileContent(config, ts.sys, process.cwd()).options;
};

const loadProject = (
    roots: readonly string[],
    changedFiles: ReadonlySet<string> | null
): IProject => {
    const files = listSourceFiles(roots).map((file) => {
        const text = fs.readFileSync(file, "utf8");
        return {
            path: file,
            text,
            lines: text.split("\n"),
            sourceFile: parseSourceFile(file, text),
            area: file.split("/").slice(0, AREA_DEPTH).join("/"),
            inScope: changedFiles === null || changedFiles.has(file),
        };
    });
    return {
        files,
        filesByPath: new Map(files.map((file) => [file.path, file])),
        compilerOptions: compilerOptionsOf(),
    };
};

const lineOf = (file: IProjectFile, position: number): number =>
    file.sourceFile.getLineAndCharacterOfPosition(position).line + 1;

const rowOf = (file: IProjectFile, line: number, text: string, group?: number): IScanRow => ({
    file: file.path,
    line,
    text,
    area: file.area,
    inScope: file.inScope,
    group,
});

const sourceLineOf = (file: IProjectFile, line: number): string =>
    file.lines[line - 1].trim().slice(0, ROW_TEXT_WIDTH);

const keepOnly = (rows: IScanRow[], prefixes: readonly string[] | undefined): IScanRow[] => {
    if (!prefixes) return rows;
    const matches = (row: IScanRow): boolean =>
        prefixes.some((prefix) => row.file.startsWith(prefix));
    const matchingGroups = new Set(
        rows.filter((row) => row.group !== undefined && matches(row)).map((row) => row.group)
    );
    return rows.filter((row) =>
        row.group === undefined ? matches(row) : matchingGroups.has(row.group)
    );
};

const functionValueOf = (node: ts.Node | undefined): ts.Node | null =>
    node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) ? node : null;

const unitNodeOf = (node: ts.Node): IUnitNode | null => {
    if (
        (ts.isFunctionDeclaration(node) ||
            ts.isMethodDeclaration(node) ||
            ts.isGetAccessorDeclaration(node) ||
            ts.isSetAccessorDeclaration(node)) &&
        node.body
    )
        return { node, name: node.name?.getText() ?? "default", nameNode: node.name };
    if (ts.isConstructorDeclaration(node) && node.body)
        return { node, name: "constructor", nameNode: undefined };
    if (
        ts.isVariableDeclaration(node) ||
        ts.isPropertyDeclaration(node) ||
        ts.isPropertyAssignment(node)
    ) {
        const value = functionValueOf(node.initializer);
        if (value) return { node: value, name: node.name.getText(), nameNode: undefined };
    }
    return null;
};

const unitNodesOf = (sourceFile: ts.SourceFile): IUnitNode[] => {
    const units: IUnitNode[] = [];
    const visit = (node: ts.Node): void => {
        const unit = unitNodeOf(node);
        if (unit) units.push(unit);
        else ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return units;
};

const leavesOf = (node: ts.Node, sourceFile: ts.SourceFile, leaves: ts.Node[] = []): ts.Node[] => {
    let childCount = 0;
    for (const child of node.getChildren(sourceFile)) {
        if (ts.isJSDoc(child)) continue;
        childCount += 1;
        leavesOf(child, sourceFile, leaves);
    }
    if (childCount === 0 && node.kind !== ts.SyntaxKind.SyntaxList) leaves.push(node);
    return leaves;
};

const leafLabelOf = (leaf: ts.Node): string => {
    if (ts.isIdentifier(leaf)) return IDENTIFIER_LABEL;
    if (ts.isNumericLiteral(leaf) || ts.isBigIntLiteral(leaf)) return NUMBER_LABEL;
    if (
        ts.isStringLiteralLike(leaf) ||
        ts.isTemplateHead(leaf) ||
        ts.isTemplateMiddleOrTemplateTail(leaf) ||
        ts.isRegularExpressionLiteral(leaf) ||
        ts.isJsxText(leaf)
    )
        return TEXT_LABEL;
    return `kind:${leaf.kind}`;
};

const draftUnitsOf = (file: IProjectFile, symbols: Map<string, number>): IDraftUnit[] =>
    unitNodesOf(file.sourceFile).map(({ node, name, nameNode }) => {
        const statementLengths: number[] = [];
        const countStatements = (child: ts.Node): void => {
            if (ts.isBlock(child))
                for (const statement of child.statements)
                    statementLengths.push(leavesOf(statement, file.sourceFile).length);
            ts.forEachChild(child, countStatements);
        };
        countStatements(node);
        const tokens = leavesOf(node, file.sourceFile)
            .filter((leaf) => !nameNode || leaf.pos < nameNode.pos || leaf.end > nameNode.end)
            .map((leaf) => {
                const label = leafLabelOf(leaf);
                const known = symbols.get(label);
                if (known !== undefined) return known;
                symbols.set(label, symbols.size);
                return symbols.size - 1;
            });
        return {
            file,
            name,
            line: lineOf(file, node.getStart(file.sourceFile)),
            tokens,
            statementLengths,
        };
    });

const lowerQuartile = (values: readonly number[]): number => {
    const sorted = values.slice().sort(ascending);
    return median(sorted.slice(0, Math.floor(sorted.length / 2)));
};

const shinglesOf = (tokens: readonly number[], length: number): number[] => {
    const hashes = new Set<number>();
    for (let start = 0; start + length <= tokens.length; start += 1) {
        let hash = FNV_OFFSET_BASIS;
        for (let offset = 0; offset < length; offset += 1)
            hash = Math.imul(hash ^ tokens[start + offset], FNV_PRIME);
        hashes.add(hash >>> 0);
    }
    return [...hashes];
};

const unitsOf = (files: readonly IProjectFile[]): { units: IUnit[]; shingleLength: number } => {
    const symbols = new Map<string, number>();
    const drafts = files.flatMap((file) => draftUnitsOf(file, symbols));
    const shingleLength = lowerQuartile(drafts.flatMap((draft) => draft.statementLengths));
    const units = drafts
        .filter((draft) => draft.tokens.length >= MINIMUM_SHINGLES * shingleLength)
        .map(({ file, name, line, tokens }) => ({
            file,
            name,
            line,
            tokenCount: tokens.length,
            shingles: shinglesOf(tokens, shingleLength),
        }));
    return { units, shingleLength };
};

const similarPairsOf = (units: readonly IUnit[]): ISimilarPair[] => {
    const postings = new Map<number, number[]>();
    units.forEach((unit, index) => {
        for (const hash of unit.shingles) {
            const owners = postings.get(hash);
            if (owners) owners.push(index);
            else postings.set(hash, [index]);
        }
    });
    const weights = new Map(
        [...postings].map(([hash, owners]) => [hash, Math.log(units.length / owners.length)])
    );
    const totals = units.map((unit) =>
        unit.shingles.reduce((sum, hash) => sum + (weights.get(hash) ?? 0), 0)
    );
    const minimumWeight = median(totals);
    const pairs: ISimilarPair[] = [];
    units.forEach((unit, first) => {
        const sharedWith = new Map<number, number>();
        for (const hash of unit.shingles) {
            const weight = weights.get(hash) ?? 0;
            for (const second of postings.get(hash) ?? [])
                if (second > first) sharedWith.set(second, (sharedWith.get(second) ?? 0) + weight);
        }
        for (const [second, shared] of sharedWith) {
            if (!unit.file.inScope && !units[second].file.inScope) continue;
            const lighter = Math.min(totals[first], totals[second]);
            const overlap = shared / lighter;
            const jaccard = shared / (totals[first] + totals[second] - shared);
            if (
                jaccard >= SIMILARITY_THRESHOLD ||
                (overlap >= SIMILARITY_THRESHOLD && lighter >= minimumWeight)
            )
                pairs.push({ first, second, overlap });
        }
    });
    return pairs;
};

const groupsOf = (units: readonly IUnit[], pairs: readonly ISimilarPair[]): IUnitGroup[] => {
    const parent = units.map((_, index) => index);
    const find = (index: number): number => {
        if (parent[index] !== index) parent[index] = find(parent[index]);
        return parent[index];
    };
    for (const { first, second } of pairs) parent[find(first)] = find(second);
    const groups = new Map<number, IUnitGroup>();
    for (const { first, second, overlap } of pairs) {
        const root = find(first);
        const group = groups.get(root) ?? {
            members: new Set<number>(),
            lowestOverlap: overlap,
            highestOverlap: overlap,
            duplicatedTokens: 0,
        };
        group.lowestOverlap = Math.min(group.lowestOverlap, overlap);
        group.highestOverlap = Math.max(group.highestOverlap, overlap);
        group.members.add(first).add(second);
        groups.set(root, group);
    }
    for (const group of groups.values()) {
        const sizes = [...group.members].map((member) => units[member].tokenCount);
        group.duplicatedTokens = sizes.reduce((sum, size) => sum + size, 0) - Math.max(...sizes);
    }
    return [...groups.values()].sort((a, b) => b.duplicatedTokens - a.duplicatedTokens);
};

const similarRowsOf = (units: readonly IUnit[], groups: readonly IUnitGroup[]): IScanRow[] =>
    groups.flatMap((group, index) =>
        [...group.members].map((member) => {
            const { file, name, line, tokenCount } = units[member];
            const range = `${group.lowestOverlap.toFixed(2)} to ${group.highestOverlap.toFixed(2)}`;
            return rowOf(
                file,
                line,
                `${name} (${tokenCount} tokens, group ${group.duplicatedTokens} duplicated, overlap ${range})`,
                index + 1
            );
        })
    );

const bareNumberRowsOf = async (files: readonly IProjectFile[]): Promise<IScanRow[]> => {
    const eslint = new ESLint({
        ruleFilter: ({ ruleId }) => ruleId === MAGIC_NUMBER_RULE,
        overrideConfig: {
            rules: {
                [MAGIC_NUMBER_RULE]: [
                    "warn",
                    {
                        ignore: IGNORED_NUMBERS,
                        ignoreArrayIndexes: true,
                        ignoreDefaultValues: true,
                        detectObjects: false,
                    },
                ],
            },
        },
    });
    const linted = new Map(
        files
            .filter((file) => !file.path.startsWith(CONSTANTS_FOLDER))
            .map((file) => [path.resolve(file.path), file])
    );
    const results = await eslint.lintFiles([...linted.keys()]);
    return results.flatMap(({ filePath, messages }) => {
        const file = linted.get(filePath);
        if (!file) return [];
        return messages.map((message) =>
            rowOf(file, message.line, sourceLineOf(file, message.line))
        );
    });
};

const shaderNumberRowsOf = (file: IProjectFile): IScanRow[] => {
    const rows: IScanRow[] = [];
    const looksLikeShader = (parts: readonly ts.LiteralLikeNode[]): boolean =>
        GLSL_WORDS.test(parts.map((part) => part.text).join("\n"));
    const numberRowsIn = (part: ts.LiteralLikeNode): IScanRow[] => {
        const raw = part.getText(file.sourceFile);
        const firstLine = lineOf(file, part.getStart(file.sourceFile));
        return [...raw.matchAll(NUMBER_IN_TEXT)]
            .filter((match) => !IGNORED_NUMBERS.includes(Number(match[0])))
            .map((match) => {
                const line = firstLine + raw.slice(0, match.index).split("\n").length - 1;
                return rowOf(file, line, `${match[0]}  ${sourceLineOf(file, line)}`);
            });
    };
    const visit = (node: ts.Node): void => {
        if (ts.isTemplateExpression(node)) {
            const parts = [node.head, ...node.templateSpans.map((span) => span.literal)];
            if (looksLikeShader(parts)) rows.push(...parts.flatMap(numberRowsIn));
            node.templateSpans.forEach((span) => visit(span.expression));
        } else if (ts.isStringLiteralLike(node)) {
            if (looksLikeShader([node])) rows.push(...numberRowsIn(node));
        } else ts.forEachChild(node, visit);
    };
    visit(file.sourceFile);
    return rows;
};

const significantDigitsOf = (literalText: string): number =>
    literalText
        .replace(/e.*$/i, "")
        .replace(/^[-+0.]+/, "")
        .replace(".", "")
        .replace(/0+$/, "").length;

const declarationPathOf = (node: ts.Node): string => {
    const names: string[] = [];
    for (let current: ts.Node | undefined = node.parent; current; current = current.parent)
        if (
            ts.isPropertyAssignment(current) ||
            ts.isVariableDeclaration(current) ||
            ts.isPropertyDeclaration(current)
        )
            names.unshift(current.name.getText());
    return names.join(".");
};

const repeatedConstantRowsOf = (files: readonly IProjectFile[]): IScanRow[] => {
    const rowsByValue = new Map<number, Map<string, IScanRow>>();
    for (const file of files.filter((candidate) => candidate.path.startsWith(CONSTANTS_FOLDER))) {
        const visit = (node: ts.Node): void => {
            if (ts.isNumericLiteral(node)) {
                const isNegative =
                    ts.isPrefixUnaryExpression(node.parent) &&
                    node.parent.operator === ts.SyntaxKind.MinusToken;
                const value = isNegative ? -Number(node.text) : Number(node.text);
                if (!IGNORED_NUMBERS.includes(value)) {
                    const declaration = declarationPathOf(node);
                    const rows = rowsByValue.get(value) ?? new Map<string, IScanRow>();
                    rows.set(
                        `${file.path} ${declaration}`,
                        rowOf(
                            file,
                            lineOf(file, node.getStart(file.sourceFile)),
                            `${value}  ${declaration}`
                        )
                    );
                    rowsByValue.set(value, rows);
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(file.sourceFile);
    }
    return [...rowsByValue]
        .filter(([, rows]) => rows.size > 1)
        .sort(
            ([firstValue, firstRows], [secondValue, secondRows]) =>
                significantDigitsOf(String(Math.abs(secondValue))) -
                    significantDigitsOf(String(Math.abs(firstValue))) ||
                secondRows.size - firstRows.size
        )
        .flatMap(([, rows], index) =>
            [...rows.values()].map((row) => ({ ...row, group: index + 1 }))
        );
};

const isFunctionValue = (statement: ts.Statement): boolean =>
    ts.isVariableStatement(statement) &&
    statement.declarationList.declarations.some((declaration) =>
        functionValueOf(declaration.initializer)
    );

const isLogicStatement = (statement: ts.Statement): boolean =>
    ts.isClassDeclaration(statement) ||
    ts.isFunctionDeclaration(statement) ||
    isFunctionValue(statement);

const sizeCapRowsOf = (file: IProjectFile): IScanRow[] => {
    const { statements } = file.sourceFile;
    const hasLogic = statements.some(isLogicStatement);
    const kind = hasLogic ? "code" : "data";
    const countsTowardCap = hasLogic ? isLogicStatement : ts.isVariableStatement;
    const countedLines = statements
        .filter(countsTowardCap)
        .reduce(
            (total, statement) =>
                total + lineOf(file, statement.getEnd()) - lineOf(file, statement.getStart()) + 1,
            0
        );
    return countedLines > LINE_CAP[kind]
        ? [
              rowOf(
                  file,
                  1,
                  `${countedLines} ${kind} lines of ${file.lines.length}, cap ${LINE_CAP[kind]}`
              ),
          ]
        : [];
};

const barrelRowsOf = (file: IProjectFile): IScanRow[] => {
    const { statements } = file.sourceFile;
    const isReExport = (statement: ts.Statement): boolean =>
        ts.isExportDeclaration(statement) && statement.moduleSpecifier !== undefined;
    return statements.length > 0 && statements.every(isReExport)
        ? [rowOf(file, 1, `${statements.length} re-exports and nothing else`)]
        : [];
};

const importGraphOf = (project: IProject): IImportGraph => {
    const cache = ts.createModuleResolutionCache(
        process.cwd(),
        (name) => name,
        project.compilerOptions
    );
    const graph: IImportGraph = {
        valueEdges: new Map(),
        usedNames: new Map(),
        usedWhole: new Set(),
    };
    for (const file of project.files) {
        const resolve = (specifier: string): string | null => {
            const resolved = ts.resolveModuleName(
                specifier,
                path.resolve(file.path),
                project.compilerOptions,
                ts.sys,
                cache
            ).resolvedModule?.resolvedFileName;
            const relative = resolved && path.relative(process.cwd(), resolved);
            return relative && project.filesByPath.has(relative) ? relative : null;
        };
        const markNamesUsed = (target: string, names: readonly string[]): void => {
            const used = graph.usedNames.get(target) ?? new Set<string>();
            names.forEach((name) => used.add(name));
            graph.usedNames.set(target, used);
        };
        const addValueEdge = (target: string): void => {
            const targets = graph.valueEdges.get(file.path) ?? new Set<string>();
            targets.add(target);
            graph.valueEdges.set(file.path, targets);
        };
        for (const statement of file.sourceFile.statements) {
            if (
                ts.isImportDeclaration(statement) &&
                ts.isStringLiteral(statement.moduleSpecifier)
            ) {
                const target = resolve(statement.moduleSpecifier.text);
                if (!target) continue;
                const clause = statement.importClause;
                const bindings = clause?.namedBindings;
                if (clause?.name) markNamesUsed(target, ["default"]);
                if (bindings && ts.isNamespaceImport(bindings)) graph.usedWhole.add(target);
                if (bindings && ts.isNamedImports(bindings))
                    markNamesUsed(
                        target,
                        bindings.elements.map(
                            (element) => (element.propertyName ?? element.name).text
                        )
                    );
                const isTypeOnly =
                    clause !== undefined &&
                    (clause.isTypeOnly ||
                        (!clause.name &&
                            bindings !== undefined &&
                            ts.isNamedImports(bindings) &&
                            bindings.elements.every((element) => element.isTypeOnly)));
                if (!isTypeOnly) addValueEdge(target);
            }
            if (
                ts.isExportDeclaration(statement) &&
                statement.moduleSpecifier &&
                ts.isStringLiteral(statement.moduleSpecifier)
            ) {
                const target = resolve(statement.moduleSpecifier.text);
                if (!target) continue;
                if (statement.exportClause && ts.isNamedExports(statement.exportClause))
                    markNamesUsed(
                        target,
                        statement.exportClause.elements.map(
                            (element) => (element.propertyName ?? element.name).text
                        )
                    );
                else graph.usedWhole.add(target);
                if (!statement.isTypeOnly) addValueEdge(target);
            }
        }
        const visit = (node: ts.Node): void => {
            const [argument] = ts.isCallExpression(node) ? node.arguments : [];
            if (
                ts.isCallExpression(node) &&
                node.expression.kind === ts.SyntaxKind.ImportKeyword &&
                argument &&
                ts.isStringLiteralLike(argument)
            ) {
                const target = resolve(argument.text);
                if (target) {
                    graph.usedWhole.add(target);
                    addValueEdge(target);
                }
            }
            if (
                ts.isImportTypeNode(node) &&
                ts.isLiteralTypeNode(node.argument) &&
                ts.isStringLiteral(node.argument.literal)
            ) {
                const target = resolve(node.argument.literal.text);
                if (target) graph.usedWhole.add(target);
            }
            ts.forEachChild(node, visit);
        };
        visit(file.sourceFile);
    }
    return graph;
};

const stronglyConnectedComponents = (
    graph: ReadonlyMap<string, ReadonlySet<string>>
): string[][] => {
    const states = new Map<string, ITarjanNode>();
    const stack: string[] = [];
    const components: string[][] = [];
    const connect = (node: string): ITarjanNode => {
        const state: ITarjanNode = { index: states.size, low: states.size, onStack: true };
        states.set(node, state);
        stack.push(node);
        for (const next of graph.get(node) ?? []) {
            const visited = states.get(next);
            const nextState = visited ?? connect(next);
            if (!visited) state.low = Math.min(state.low, nextState.low);
            else if (nextState.onStack) state.low = Math.min(state.low, nextState.index);
        }
        if (state.low === state.index) {
            const component: string[] = [];
            let member = stack.pop();
            while (member !== undefined) {
                const memberState = states.get(member);
                if (memberState) memberState.onStack = false;
                component.push(member);
                if (member === node) break;
                member = stack.pop();
            }
            components.push(component);
        }
        return state;
    };
    for (const node of graph.keys()) if (!states.has(node)) connect(node);
    return components.filter((component) => component.length > 1);
};

const fileCycleRowsOf = (project: IProject, graph: IImportGraph): IScanRow[] =>
    stronglyConnectedComponents(graph.valueEdges).flatMap((component, index) =>
        component.flatMap((member) => {
            const file = project.filesByPath.get(member);
            return file
                ? [rowOf(file, 1, `in a cycle of ${component.length} files`, index + 1)]
                : [];
        })
    );

const folderCycleRowsOf = (project: IProject, graph: IImportGraph): IScanRow[] => {
    const folderEdges = new Map<string, Map<string, IFolderEdge>>();
    for (const [from, targets] of graph.valueEdges)
        for (const to of targets) {
            const [fromFolder, toFolder] = [path.dirname(from), path.dirname(to)];
            const fromFile = project.filesByPath.get(from);
            if (fromFolder === toFolder || !fromFile) continue;
            const edges = folderEdges.get(fromFolder) ?? new Map<string, IFolderEdge>();
            const edge = edges.get(toFolder) ?? { count: 0, file: fromFile };
            edge.count += 1;
            edge.file = edge.file.inScope ? edge.file : fromFile;
            edges.set(toFolder, edge);
            folderEdges.set(fromFolder, edges);
        }
    const folderGraph = new Map(
        [...folderEdges].map(([folder, edges]) => [folder, new Set(edges.keys())])
    );
    return stronglyConnectedComponents(folderGraph).flatMap((component, index) =>
        component
            .flatMap((from) =>
                [...(folderEdges.get(from) ?? [])]
                    .filter(([to]) => component.includes(to))
                    .map(([to, { count, file }]) => ({ from, to, count, file }))
            )
            .sort((a, b) => a.count - b.count)
            .map(({ from, to, count, file }) => ({
                ...rowOf(file, 1, `${from} imports ${to}: ${count} file imports`, index + 1),
                file: from,
            }))
    );
};

const bindingNamesOf = (name: ts.BindingName): string[] => {
    if (ts.isIdentifier(name)) return [name.text];
    return name.elements.flatMap((element) =>
        ts.isBindingElement(element) ? bindingNamesOf(element.name) : []
    );
};

const hasModifier = (statement: ts.Statement, kind: ts.SyntaxKind): boolean =>
    ts.canHaveModifiers(statement) &&
    (ts.getModifiers(statement)?.some((modifier) => modifier.kind === kind) ?? false);

const exportsOf = (file: IProjectFile): IExport[] =>
    file.sourceFile.statements.flatMap((statement) => {
        const line = lineOf(file, statement.getStart(file.sourceFile));
        const exported = (names: readonly string[]): IExport[] =>
            names.map((name) => ({ name, line }));
        if (ts.isExportAssignment(statement)) return exported(["default"]);
        if (ts.isExportDeclaration(statement))
            return statement.exportClause && ts.isNamedExports(statement.exportClause)
                ? exported(statement.exportClause.elements.map((element) => element.name.text))
                : [];
        if (!hasModifier(statement, ts.SyntaxKind.ExportKeyword)) return [];
        if (ts.isVariableStatement(statement))
            return exported(
                statement.declarationList.declarations.flatMap((declaration) =>
                    bindingNamesOf(declaration.name)
                )
            );
        if (hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) return exported(["default"]);
        if (
            ts.isFunctionDeclaration(statement) ||
            ts.isClassDeclaration(statement) ||
            ts.isInterfaceDeclaration(statement) ||
            ts.isTypeAliasDeclaration(statement) ||
            ts.isEnumDeclaration(statement)
        )
            return statement.name ? exported([statement.name.text]) : [];
        return [];
    });

const identifierCountsOf = (file: IProjectFile): Map<string, number> => {
    const counts = new Map<string, number>();
    const visit = (node: ts.Node): void => {
        if (ts.isIdentifier(node)) counts.set(node.text, (counts.get(node.text) ?? 0) + 1);
        ts.forEachChild(node, visit);
    };
    visit(file.sourceFile);
    return counts;
};

const unusedExportRowsOf = (file: IProjectFile, graph: IImportGraph): IScanRow[] => {
    if (file.path.startsWith(FRAMEWORK_FOLDER) || graph.usedWhole.has(file.path)) return [];
    const used = graph.usedNames.get(file.path);
    const unused = exportsOf(file).filter(({ name }) => !used?.has(name));
    if (unused.length === 0) return [];
    const counts = identifierCountsOf(file);
    return unused.map(({ name, line }) =>
        rowOf(
            file,
            line,
            (counts.get(name) ?? 0) > 1
                ? `${name}: used only in this file, drop export`
                : `${name}: not used anywhere`
        )
    );
};

const ruleRowsOf = (files: readonly IProjectFile[]): Record<RuleSectionKey, IScanRow[]> => {
    const rows: Record<RuleSectionKey, IScanRow[]> = {
        comment: [],
        assertion: [],
        directive: [],
        errorMessage: [],
        jsxText: [],
    };
    for (const file of files) {
        const seenComments = new Set<number>();
        const addComments = (ranges: ts.CommentRange[] | undefined): void => {
            for (const range of ranges ?? []) {
                if (seenComments.has(range.pos)) continue;
                seenComments.add(range.pos);
                const text = file.text.slice(range.pos, range.end);
                const row = rowOf(file, lineOf(file, range.pos), text.slice(0, ROW_TEXT_WIDTH));
                rows.comment.push(row);
                if (LINT_DIRECTIVE.test(text)) rows.directive.push(row);
            }
        };
        const checksErrorMessages =
            file.path.startsWith(`${SOURCE_ROOT}/`) && file.path !== STRINGS_FILE;
        const visit = (node: ts.Node): void => {
            addComments(ts.getLeadingCommentRanges(file.text, node.pos));
            addComments(ts.getTrailingCommentRanges(file.text, node.end));
            const line = (): number => lineOf(file, node.getStart(file.sourceFile));
            if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node))
                rows.assertion.push(
                    rowOf(
                        file,
                        line(),
                        `as ${node.type.getText(file.sourceFile)}`.slice(0, ROW_TEXT_WIDTH)
                    )
                );
            if (
                checksErrorMessages &&
                ts.isNewExpression(node) &&
                ts.isIdentifier(node.expression) &&
                ERROR_CLASS_NAME.test(node.expression.text)
            ) {
                const [message] = node.arguments ?? [];
                if (
                    message &&
                    (ts.isStringLiteralLike(message) || ts.isTemplateExpression(message))
                )
                    rows.errorMessage.push(rowOf(file, line(), sourceLineOf(file, line())));
            }
            if (ts.isJsxText(node) && node.text.trim() !== "")
                rows.jsxText.push(rowOf(file, line(), node.text.trim().slice(0, ROW_TEXT_WIDTH)));
            ts.forEachChild(node, visit);
        };
        visit(file.sourceFile);
    }
    return rows;
};

const printSection = (section: IReportSection): void => {
    if (section.note) console.log(section.note);
    const scoped = section.rows.filter((row) => row.inScope);
    const groups = new Set(scoped.flatMap((row) => (row.group === undefined ? [] : [row.group])));
    const countsByArea = new Map<string, number>();
    for (const row of scoped) countsByArea.set(row.area, (countsByArea.get(row.area) ?? 0) + 1);
    const leaders = [...countsByArea]
        .sort((a, b) => b[1] - a[1])
        .slice(0, AREA_LEADERS)
        .map(([area, count]) => `${area} ${count}`)
        .join(", ");
    const groupNote = groups.size > 0 ? ` in ${groups.size} groups` : "";
    console.log(
        `${section.name}: ${scoped.length} rows${groupNote} (of ${section.rows.length})${leaders ? `  | ${leaders}` : ""}`
    );
    for (const group of [...groups].slice(0, TOP_GROUPS)) {
        const members = section.rows.filter((row) => row.group === group);
        console.log(`  #${group} ${members.map((row) => `${row.file}:${row.line}`).join("  ")}`);
    }
};

const markdownOf = (reportName: string, sections: readonly IReportSection[]): string => {
    const lines = [`# scan-code ${reportName}`];
    for (const section of sections) {
        lines.push("", `## ${section.name}: ${section.rows.length} rows`);
        if (section.note) lines.push("", section.note);
        const keyOf = (row: IScanRow): string =>
            row.group === undefined ? row.file : `group ${row.group}`;
        const blocks = new Map<string, IScanRow[]>();
        for (const row of section.rows) {
            const block = blocks.get(keyOf(row));
            if (block) block.push(row);
            else blocks.set(keyOf(row), [row]);
        }
        const isGrouped = section.rows.some((row) => row.group !== undefined);
        const ordered = isGrouped
            ? [...blocks]
            : [...blocks].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
        for (const [key, rows] of ordered)
            lines.push(
                "",
                `### ${key} (${rows.length})`,
                ...rows.map(
                    (row) =>
                        `- ${row.file}:${row.line} ${row.text}${row.inScope ? "" : " (not on the branch)"}`
                )
            );
    }
    return `${lines.join("\n")}\n`;
};

const REPORT_FACTORIES = new Map<string, () => ScanReport>([
    ["similar", () => new SimilarFunctionsReport()],
    ["numbers", () => new NumbersReport()],
    ["structure", () => new StructureReport()],
]);
