import { registerHooks } from 'node:module'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && !specifier.endsWith('.ts') && !specifier.endsWith('.js') && context.parentURL) {
      const candidate = fileURLToPath(new URL(specifier + '.ts', context.parentURL))
      if (existsSync(candidate)) return next(specifier + '.ts', context)
    }
    return next(specifier, context)
  }
})
