import {Module} from "@nestjs/common";
import {AuthService, ACCESS_TOKEN_TTL} from "./auth.service";
import { HttpModule } from "@nestjs/axios";
import { JwtModule } from "@nestjs/jwt";
import { MongooseModule } from "@nestjs/mongoose";
import RefreshTokenSchema from "../../schemas/RefreshToken.model";
import MemberSchema from "../../schemas/Member.model";


@Module({
  imports: [
    HttpModule,
    MongooseModule.forFeature([
      { name: "RefreshToken", schema: RefreshTokenSchema },
      { name: "Member", schema: MemberSchema },
    ]),
    /**
     * registerAsync reads the secret after ConfigModule has loaded .env.
     * The old `${process.env.SECRET_TOKEN}` was evaluated at import time and
     * silently became the string "undefined" when the variable was missing,
     * which made every access token forgeable. Refuse to start instead.
     */
    JwtModule.registerAsync({
      useFactory: () => {
        const secret = process.env.SECRET_TOKEN;
        if (!secret || secret === "undefined") {
          throw new Error("SECRET_TOKEN is not set; refusing to start.");
        }
        if (secret.length < 32) {
          console.warn("WARNING: SECRET_TOKEN is shorter than 32 characters; use a long random value.");
        }
        return { secret, signOptions: { expiresIn: ACCESS_TOKEN_TTL } };
      },
    })
  ],
  providers: [AuthService],
  exports: [AuthService],
})
export class AuthModule {}
