export default function resolveCompiler(
  compilerDep: string,
  componentPath: string
): string | undefined {
  try {
    return require.resolve(compilerDep, { paths: [componentPath] });
  } catch {
    return undefined;
  }
}
