export interface PreloadedModule<T> {
  preload: () => Promise<T>
}

export function createPreloadedModule<T>(loader: () => Promise<T>): PreloadedModule<T> {
  let value: T | undefined
  let loaded = false
  let promise: Promise<T> | null = null

  return {
    preload: () => {
      if (loaded) return Promise.resolve(value as T)
      if (!promise) {
        promise = loader()
          .then((nextValue) => {
            value = nextValue
            loaded = true
            return nextValue
          })
          .catch((error) => {
            promise = null
            throw error
          })
      }
      return promise
    }
  }
}