import { Context, Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { Member } from '../../libs/dto/member/member';
import { MemberType } from '../../libs/enums/member.enum';

/**
 * Field-level privacy for Member, applied everywhere a Member is returned
 * (getMember, getAgents, every `memberData` lookup, followers, notifications'
 * authorData, ...).
 *
 * memberPhone used to be readable by anyone, without logging in, for every
 * member. Dealers (AGENT) and the admin publish their phone on purpose — the
 * "call dealer" button needs it — so it stays public for them. An ordinary
 * USER's phone is shown only to that user and to the admin.
 *
 * The viewer is whatever the operation's guard (AuthGuard / WithoutGuard /
 * RolesGuard) put on `req.body.authMember`; with no guard it is a guest.
 */
@Resolver(() => Member)
export class MemberFieldsResolver {
	@ResolveField(() => String, { name: 'memberPhone', nullable: true })
	public memberPhone(@Parent() member: Member, @Context() ctx: any): string | null {
		const phone = member?.memberPhone ?? null;
		if (!phone) return null;
		if (member.memberType === MemberType.AGENT || member.memberType === MemberType.ADMIN) return phone;

		const viewer = ctx?.req?.body?.authMember;
		if (!viewer) return null;
		if (viewer.memberType === MemberType.ADMIN) return phone;
		if (member._id && viewer._id && String(viewer._id) === String(member._id)) return phone;
		return null;
	}
}
