const here = new URL('./', import.meta.url);
export async function resolve(specifier, context, next) {
    if (specifier.startsWith('gi://')) {
        const name = specifier.slice(5).split('?')[0];
        return {url: new URL(`gi-${name}.mjs`, here).href, shortCircuit: true};
    }
    if (specifier === 'cairo')
        return {url: new URL('cairo.mjs', here).href, shortCircuit: true};
    return next(specifier, context);
}
