export type ShowToast = (title: string, options?: { id?: string }) => void

export interface Toast {
  success: ShowToast
  warning: ShowToast
  error: ShowToast
}

export const toast: Toast = {
  success: () => {},
  warning: () => {},
  error: () => {},
}
