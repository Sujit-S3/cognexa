import { UserRecord } from '../domain/types'

declare global {
  namespace Express {
    interface Request {
      user?: UserRecord
      token?: string
    }
  }
}

export {}
