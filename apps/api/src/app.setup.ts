import type { INestApplication } from '@nestjs/common';
import type { Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import { ClsMiddleware } from 'nestjs-cls';
import { REQUEST_ID_HEADER, resolveRequestId } from './common/request-id.js';

/**
 * HTTP set-up shared by main.ts and the e2e tests, so tests run the app exactly as production does.
 * Call it before `app.init()` / `app.listen()`.
 */
export function setUpApp(app: INestApplication): void {
  // The request context (AsyncLocalStorage, read by StoreContext and the logger) and the request
  // id come first, before Nest adds its body parser in init(): a request whose JSON cannot even be
  // parsed still gets an id, and so does one a guard refuses.
  const requestContext = new ClsMiddleware({
    generateId: true,
    idGenerator: (req: Request) => resolveRequestId(req.headers['x-request-id']),
    setup: (cls, _req: Request, res: Response) => {
      res.setHeader(REQUEST_ID_HEADER, cls.getId());
    },
  });
  app.use(requestContext.use);
  // Reads the Cookie header into req.cookies (the refresh cookie). Unsigned: the token is its own proof.
  app.use(cookieParser());
}
