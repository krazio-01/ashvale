import ts from "typescript";
import { listFilesRecursively } from "../pipeline";

export const SOURCE_ROOT = "src";
export const TOOLS_ROOT = "tools";

const SOURCE_FILE_PATTERN = /\.tsx?$/;
const DECLARATION_FILE_PATTERN = /\.d\.ts$/;

export const listSourceFiles = (roots: readonly string[]): string[] =>
    roots
        .flatMap((root) => listFilesRecursively(root))
        .filter((file) => SOURCE_FILE_PATTERN.test(file) && !DECLARATION_FILE_PATTERN.test(file))
        .sort();

export const parseSourceFile = (file: string, text: string): ts.SourceFile =>
    ts.createSourceFile(
        file,
        text,
        ts.ScriptTarget.Latest,
        true,
        file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );
