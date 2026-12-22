# Dead path references

The `dead-paths` rule checks explicit single-backtick paths in visible instruction text. In addition to exact repository-relative files and directories, it checks glob patterns when they look like repository references.

- `*` matches zero or more characters within a component (for example, `src/*.ts`).
- `?` matches one character within a component (for example, `src/test?.ts`).
- `**` by itself as a path component matches zero or more directory levels, so `src/**/*.test.ts` includes files directly in `src` and files deeper in its tree.
- A trailing `/` requires a directory match.

For nested instruction files, a match in the instruction's scope or at the repository root passes. A pattern with no matches in either scope produces a `dead-paths` finding; it never receives an automatic rewrite or case correction.

Absolute paths, parent traversal, URLs, ambiguous package aliases, bracket classes and brace expansion are not supported. For a wildcard at the repository root without a recognized filename extension, make the reference explicit with `./`. The scanner does not follow symlinks. Wildcard directory discovery skips the same default dependency, VCS and build directories as recursive instruction discovery, and configured `exclude` directories; explicitly named directory components are still checked. If the bounded traversal cannot finish, it does not declare the pattern stale.

No runtime dependencies or shell expansion are used.
