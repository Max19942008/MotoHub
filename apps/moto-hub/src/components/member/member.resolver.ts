import { Mutation, Resolver, Query, Args, Context } from '@nestjs/graphql';
import { RateLimiter, clientIp } from '../../libs/rate-limit';
import { MemberService } from './member.service';
import { InternalServerErrorException, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { AgentsInquiry, LoginInput, MemberInput, MembersInquiry } from '../../libs/dto/member/member.input';
import { AuthTokens, Member, Members } from '../../libs/dto/member/member';
import { AuthGuard } from '../auth/guards/auth.guard';
import { AuthMember } from '../auth/decorators/authMember.decorator';
import { ObjectId } from 'mongoose';
import { RolesGuard } from '../auth/guards/roles.guard';
import { MemberType } from '../../libs/enums/member.enum';
import { Roles } from '../auth/decorators/roles.decorator';
import { MemberUpdate } from '../../libs/dto/member/member.update';
import { WithoutGuard } from '../auth/guards/without.guard';
import { shapeIntoMongoObjectId, validMimeTypes, saveImage } from '../../libs/config';

import { GraphQLUpload, FileUpload } from 'graphql-upload';
import { Message } from '../../libs/enums/common.enum';
import { OrdinaryInquiry } from '../../libs/dto/property/property.input';


const MINUTE = 60_000;
const loginIpLimiter = new RateLimiter(30, 15 * MINUTE, 'Too many login attempts, please try again later');
const loginNickLimiter = new RateLimiter(10, 15 * MINUTE, 'Too many login attempts, please try again later');
const signupLimiter = new RateLimiter(10, 60 * MINUTE, 'Too many sign-ups from this network, please try again later');

@Resolver()
export class MemberResolver {
  constructor(private readonly memberService: MemberService) {}

  @Mutation(() => Member)
  public async signup(@Args("input") input: MemberInput, @Context() ctx: any): Promise<Member> {
    /** Never log the raw input — it carries the plaintext password, and container
     *  logs are kept on the server. Nick alone is enough to trace a signup. */
    console.log("Mutation:signup", input.memberNick);
    signupLimiter.consume(clientIp(ctx?.req));
    return await this.memberService.signup(input);
  };


  /**
   * Brute-force protection: a cap per IP, and a tighter cap per nick so one
   * account cannot be guessed from many addresses. A successful login clears
   * the nick's counter.
   */
  @Mutation(() => Member)
  public async login(@Args("input") input: LoginInput, @Context() ctx: any): Promise<Member> {
    console.log("Mutation:login");
    const nickKey = String(input?.memberNick ?? '').toLowerCase();
    loginIpLimiter.consume(clientIp(ctx?.req));
    loginNickLimiter.consume(nickKey);
    const result = await this.memberService.login(input);
    loginNickLimiter.reset(nickKey);
    return result;
  };


  /**
   * Access tokens are short-lived, so the client trades this refresh token for a
   * new pair. Single-use: the presented token is consumed and replaced.
   */
  @Mutation(() => AuthTokens)
  public async refreshToken(@Args("refreshToken") refreshToken: string): Promise<AuthTokens> {
    console.log("Mutation:refreshToken");
    return await this.memberService.refreshTokens(refreshToken);
  };


  @Mutation(() => Boolean)
  public async logout(@Args("refreshToken") refreshToken: string): Promise<boolean> {
    console.log("Mutation:logout");
    return await this.memberService.logout(refreshToken);
  };


   @UseGuards(AuthGuard)
    @Query(
      () => String)
  public async checkAuth(@AuthMember("memberNick") memberNick: string):Promise<string> {
    console.log("Query:checkAuth");
    console.log("memberNick:",memberNick);
     return `Hi ${memberNick}`;
  };


    @Roles(MemberType.USER,MemberType.AGENT)
   @UseGuards(RolesGuard )
    @Query(() => String)
  public async checkAuthRoles(@AuthMember() authMember: Member):Promise<string> {
    console.log("Query:checkAuthRoles");
     return `Hi ${authMember.memberNick} you are ${authMember.memberType} memberId ${authMember._id}`
  };

 
    @UseGuards(AuthGuard )
    @Mutation(() => Member)
   public async updateMember(
    @Args("input") input: MemberUpdate,
    @AuthMember("_id") memberId: ObjectId
   ):Promise<Member> {
    console.log("Mutation:updateMember");
    delete input._id; 
     return await this.memberService.updateMember(memberId, input);
  };
  
  
     @UseGuards(WithoutGuard)
     @Query(() => Member)
     public async getMember(@Args("memberId") input: string,
       @AuthMember("_id") memberId: ObjectId):Promise<Member> {
     console.log("Query:getMember");
      console.log("memberId:", memberId);
     const targetId = shapeIntoMongoObjectId(input);
      return await this.memberService.getMember(memberId,targetId);
  };


  @UseGuards(WithoutGuard)
	@Query(() => Members)
	public async getAgents(@Args('input') input: AgentsInquiry, @AuthMember('_id') memberId: ObjectId): Promise<Members> {
		console.log('Query: getAgents:');
		return await this.memberService.getAgents(memberId, input);
	};

		@UseGuards(AuthGuard)
	@Mutation(() => Member)
	public async likeTargetMember(
		@Args('memberId') input: string,
		@AuthMember('_id') memberId: ObjectId,
	): Promise<Member> {
		console.log('Mutation: likeTargetMember');
		const likeRefId = shapeIntoMongoObjectId(input);
		return await this.memberService.likeTargetMember(memberId, likeRefId);
	};
	

  /** BLOCK — App Store Guideline 1.2 requires a way to block abusive users **/

	@UseGuards(AuthGuard)
	@Mutation(() => Boolean)
	public async blockMember(
		@Args('memberId') input: string,
		@AuthMember('_id') memberId: ObjectId,
	): Promise<boolean> {
		console.log('Mutation: blockMember');
		const blockedId = shapeIntoMongoObjectId(input);
		return await this.memberService.blockMember(memberId, blockedId);
	};


	@UseGuards(AuthGuard)
	@Mutation(() => Boolean)
	public async unblockMember(
		@Args('memberId') input: string,
		@AuthMember('_id') memberId: ObjectId,
	): Promise<boolean> {
		console.log('Mutation: unblockMember');
		const blockedId = shapeIntoMongoObjectId(input);
		return await this.memberService.unblockMember(memberId, blockedId);
	};


	@UseGuards(AuthGuard)
	@Query(() => Members)
	public async getBlockedMembers(
		@Args('input') input: OrdinaryInquiry,
		@AuthMember('_id') memberId: ObjectId,
	): Promise<Members> {
		console.log('Query: getBlockedMembers');
		return await this.memberService.getBlockedMembers(memberId, input);
	};


  /** ADMIN **/
	@Roles(MemberType.ADMIN)
	@UseGuards(RolesGuard)
	@Query(() => Members)
	public async getAllMembersByAdmin(@Args('input') input: MembersInquiry): Promise<Members> {
		console.log('Query: getAllMembersByAdmin:');
		return await this.memberService.getAllMembersByAdmin(input);
	};

  	// Authoration: ADMIN
	@Roles(MemberType.ADMIN)
	@UseGuards(RolesGuard)
	@Mutation(() => Member)
	public async updateMemberByAdmin(@Args('input') input: MemberUpdate): Promise<Member> {
		console.log('Mutation:updateMemberByAdmin');
		return await this.memberService.updateMemberByAdmin(input);
	};

  /** UPLOADER **/

	@UseGuards(AuthGuard)
	@Mutation((returns) => String)
	public async imageUploader(
		@Args({ name: 'file', type: () => GraphQLUpload })
		{ createReadStream, filename, mimetype }: FileUpload,
		@Args('target') target: string,
	): Promise<string> {
		console.log('Mutation: imageUploader');

		if (!/^[a-zA-Z0-9_-]+$/.test(target)) throw new Error(Message.UPLOAD_FAILED);
		if (!filename) throw new Error(Message.UPLOAD_FAILED);
		const validMime = validMimeTypes.includes(mimetype);
		if (!validMime) throw new Error(Message.PROVIDE_ALLOWED_FORMAT);

		try {
			return await saveImage(createReadStream(), target, mimetype);
		} catch (err: any) {
			console.error('Upload failed:', err?.message);
			throw new Error(Message.UPLOAD_FAILED);
		}
	};


	@UseGuards(AuthGuard)
	@Mutation(() => [String])
	public async imagesUploader(
		@Args('files', { type: () => [GraphQLUpload] })
		files: Promise<FileUpload>[],
		@Args('target') target: string,
	): Promise<string[]> {
		console.log('Mutation: imagesUploader');

		if (!/^[a-zA-Z0-9_-]+$/.test(target)) throw new Error(Message.UPLOAD_FAILED);

		const uploadedImages: string[] = [];
		let lastError: string | null = null;

		const promisedList = files.map(async (img: Promise<FileUpload>, index: number) => {
			try {
				const { filename, mimetype, createReadStream } = await img;

				const validMime = validMimeTypes.includes(mimetype);
				if (!validMime) throw new Error(Message.PROVIDE_ALLOWED_FORMAT);

				uploadedImages[index] = await saveImage(createReadStream(), target, mimetype);
			} catch (err: any) {
				lastError = err.message;
				console.error('Upload failed:', err.message);
			}
		});

		await Promise.all(promisedList);
		const saved = uploadedImages.filter(Boolean);

		/** Returning an empty list looked like success to the client and left the
		 *  form stuck with no images and no explanation. Say what went wrong. */
		if (!saved.length) throw new Error(lastError ?? Message.UPLOAD_FAILED);

		return saved;
	};


}