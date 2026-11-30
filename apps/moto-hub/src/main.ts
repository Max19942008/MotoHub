import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { ValidationPipe } from "@nestjs/common";
import { LoggingInterceptor } from "./libs/interceptor/Logging.interceptor";
import { graphqlUploadExpress } from 'graphql-upload';
import * as express from "express";
import { WsAdapter } from "@nestjs/platform-ws";


async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.useGlobalPipes(new ValidationPipe());
  app.useGlobalInterceptors(new LoggingInterceptor());
  app.enableCors({origin: true, credentials: true});

  app.use(graphqlUploadExpress({maxFileSize: 15000000, maxFiles: 10}));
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



