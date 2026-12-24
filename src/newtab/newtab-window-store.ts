export interface NewtabWindowActions {
  onPointerCancel: (event: PointerEvent) => void
  onPointerMove: (event: PointerEvent) => void
  onPointerUp: (event: PointerEvent) => void
  onResize: (event: UIEvent) => void
}

const EMPTY_WINDOW_ACTIONS: NewtabWindowActions = {
  onPointerCancel: () => {},
  onPointerMove: () => {},
  onPointerUp: () => {},
  onResize: () => {}
}

let newtabWindowActions: NewtabWindowActions = EMPTY_WINDOW_ACTIONS

export function registerNewtabWindowActions(actions: NewtabWindowActions): () => void {
  newtabWindowActions = actions
  return () => {
    if (newtabWindowActions === actions) {
      newtabWindowActions = EMPTY_WINDOW_ACTIONS
    }
  }
}

export function dispatchNewtabWindowResize(event: UIEvent): void {
  newtabWindowActions.onResize(event)
}
