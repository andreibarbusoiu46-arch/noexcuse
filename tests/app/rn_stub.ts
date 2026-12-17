// Minimal stand-in for react-native so pure app helpers (src/lib) can be unit-tested under Deno.
// deno-lint-ignore no-explicit-any
export const Platform = { OS: "web" as string, select: (o: Record<string, any>) => o.web ?? o.default };
export default { Platform };
