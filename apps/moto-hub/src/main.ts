import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { ValidationPipe } from "@nestjs/common";
import { LoggingInterceptor } from "./libs/interceptor/Logging.interceptor";
import { graphqlUploadExpress } from 'graphql-upload';
import * as express from "express";
import { WsAdapter } from "@nestjs/platform-ws";


/**
 * CORS used to reflect every origin with credentials. Now only the site's own
 * origins are allowed: FRONTEND_URL (plus its www. form) and any extra origins
 * in CORS_ORIGINS (comma separated, e.g. an admin panel). Outside production,
 * localhost ports are allowed for development. Requests without an Origin
 * header (the mobile apps, curl, server-to-server) are not affected by CORS.
 */
function corsOrigin() {
  const allowed = new Set<string>();
  const add = (value?: string) => {
    if (!value) return;
    try {
      const u = new URL(value.trim());
      allowed.add(u.origin);
      if (!u.hostname.startsWith("www.")) allowed.add(`${u.protocol}//www.${u.host}`);
    } catch {
      /* ignore malformed entries */
    }
  };
  add(process.env.FRONTEND_URL ?? "https://motopresto.online");
  (process.env.CORS_ORIGINS ?? "").split(",").forEach(add);
  const isDev = process.env.NODE_ENV !== "production";

  return (origin: string | undefined, cb: (err: Error | null, allow?: boolean) => void) => {
    if (!origin) return cb(null, true);
    if (allowed.has(origin)) return cb(null, true);
    if (isDev && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return cb(null, true);
    return cb(null, false);
  };
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.useGlobalPipes(new ValidationPipe());
  app.useGlobalInterceptors(new LoggingInterceptor());
  app.enableCors({ origin: corsOrigin(), credentials: true });

  app.use(graphqlUploadExpress({maxFileSize: 15000000, maxFiles: 15}));
  /**
   * Only image files are ever served from ./uploads. Anything else that may
   * already sit there (e.g. an .html uploaded before the extension fix) is a 404,
   * and nosniff + a locked-down CSP keep browsers from running a served file.
   */
  app.use("/uploads", (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!/\.(png|jpe?g)$/i.test(req.path)) return res.status(404).end();
    next();
  });
  app.use("/uploads", express.static("./uploads", {
    dotfiles: "deny",
    index: false,
    setHeaders: (res) => {
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    },
  }));

  app.useWebSocketAdapter(new WsAdapter(app));
  await app.listen(process.env.PORT_API ?? 3000);
}


bootstrap();



