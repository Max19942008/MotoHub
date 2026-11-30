import { BadRequestException, Injectable, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, ObjectId } from 'mongoose';
import moment from 'moment';
import { ViewService } from '../view/view.service';
import { LikeService } from '../like/like.service';
import { MemberService } from '../member/member.service';
import { NotificationService } from '../notification/notification.service';
import { Part, Parts } from '../../libs/dto/part/part';
import { AgentPartsInquiry, AllPartsInquiry, PartInput, PartsInquiry } from '../../libs/dto/part/part.input';
import { PartUpdate } from '../../libs/dto/part/part.update';
import { OrdinaryInquiry } from '../../libs/dto/property/property.input';
import { Direction, Message } from '../../libs/enums/common.enum';
import { PartStatus } from '../../libs/enums/part.enum';
import { ViewGroup } from '../../libs/enums/view.enum';
import { LikeGroup } from '../../libs/enums/like.enum';
import { NotificationGroup, NotificationStatus, NotificationType } from '../../libs/enums/notification.enum';
import { LikeInput } from '../../libs/dto/like/like.input';
import { StatisticModifier, T } from '../../libs/types/common';
import { applyBlockFilter, escapeRegex, lookupAuthMemberLiked, lookupMember, shapeIntoMongoObjectId } from '../../libs/config';
import { MePartInterested } from '../../libs/dto/interest/interest';

const isLivePart = (status: PartStatus) => status === PartStatus.ACTIVE || status === PartStatus.HOLD;

@Injectable()
export class PartService {
	constructor(
		@InjectModel('Part') private readonly partModel: Model<Part>,
		@InjectModel('PartInterest') private readonly partInterestModel: Model<T>,
		private memberService: MemberService,
		private viewService: ViewService,
		private likeService: LikeService,
		private notificationService: NotificationService,
	) {}

	public async createPart(input: PartInput): Promise<Part> {
		try {
			const result = await this.partModel.create(input);

			/** Increase MemberParts **/
			await this.memberService.memberStatsEditer({
				_id: result.memberId,
				targetKey: 'memberParts',
				modifier: 1,
			});
			return result;
		} catch (err: any) {
			console.log('Error, PartService.createPart:', err.message);
			throw new BadRequestException(Message.CREATE_FAILED);
		}
	}

	public async getPart(memberId: ObjectId, partId: ObjectId): Promise<Part> {
		const search: T = { _id: partId, partStatus: PartStatus.ACTIVE };

		const targetPart: Part = await this.partModel.findOne(search).lean().exec();
		if (!targetPart) throw new NotFoundException(Message.NO_DATA_FOUND);

		if (memberId) {
			const viewInput = { memberId: memberId, viewRefId: partId, viewGroup: ViewGroup.PART };
			const newView = await this.viewService.recordView(viewInput);
			if (newView) {
				await this.partStatsEditor({ _id: partId, targetKey: 'partViews', modifier: 1 });
				targetPart.partViews++;
			}
			/** ME LIKED **/
			const likeInput = { memberId: memberId, likeRefId: partId, likeGroup: LikeGroup.PART };
			targetPart.meLiked = await this.likeService.checkLikeExistence(likeInput);

			/** ME INTERESTED — so a returning buyer sees they already asked. **/
			targetPart.meInterested = await this.checkInterestExistence(memberId, partId);
		}

		targetPart.memberData = await this.memberService.getMemberForDisplay(targetPart.memberId);
		return targetPart;
	}

	public async updatePart(memberId: ObjectId, input: PartUpdate): Promise<Part> {
		const { partStatus } = input;
		/** Any non-deleted listing is editable, so HOLD/SOLD parts can be re-listed. */
		const search = { _id: input._id, memberId, partStatus: { $ne: PartStatus.DELETE } };
		const before = await this.partModel.findOne(search).select('partStatus').exec();
		if (!before) throw new InternalServerErrorException(Message.UPDATE_FAILED);

		/** Write onto `input` — that is the document handed to Mongo. */
		if (partStatus === PartStatus.SOLD && before.partStatus !== PartStatus.SOLD) input.soldAt = moment().toDate();
		else if (partStatus === PartStatus.DELETE) input.deletedAt = moment().toDate();

		const result = await this.partModel.findOneAndUpdate(search, input, { new: true }).exec();
		if (!result) throw new InternalServerErrorException(Message.UPDATE_FAILED);

		/** memberParts counts live (ACTIVE or HOLD) listings. */
		const modifier = Number(isLivePart(result.partStatus)) - Number(isLivePart(before.partStatus));
		if (modifier !== 0) {
			await this.memberService.memberStatsEditer({
				_id: memberId,
				targetKey: 'memberParts',
				modifier,
			});
		}

		return result;
	}

	public async getParts(memberId: ObjectId, input: PartsInquiry): Promise<Parts> {
		const match: T = { partStatus: PartStatus.ACTIVE };
		const sort: T = { [input?.sort ?? 'createdAt']: input?.direction ?? Direction.DESC };

		this.shapeMatchQuery(match, input);
		applyBlockFilter(match, await this.memberService.getBlockedMemberIds(memberId));
		console.log('match:', match);

		const result = await this.partModel
			.aggregate([
				{ $match: match },
				{ $sort: sort },
				{
					$facet: {
						list: [
							{ $skip: (input.page - 1) * input.limit },
							{ $limit: input.limit },
							/** LIKED PARTS **/
							lookupAuthMemberLiked(memberId),
							lookupMember,
							{ $unwind: '$memberData' },
						],
						metaCounter: [{ $count: 'total' }],
					},
				},
			])
			.exec();
		if (!result.length) throw new NotFoundException(Message.NO_DATA_FOUND);

		return result[0];
	}

	private shapeMatchQuery(match: T, input: PartsInquiry): void {
		const {
			memberId,
			categoryList,
			typeList,
			locationList,
			brandList,
			conditionList,
			pricesRange,
			periodsRange,
			stockRange,
			options,
			text,
		} = input.search;

		if (memberId) match.memberId = shapeIntoMongoObjectId(memberId);
		if (categoryList && categoryList.length) match.partCategory = { $in: categoryList };
		if (typeList && typeList.length) match.partType = { $in: typeList };
		if (locationList && locationList.length) match.partLocation = { $in: locationList };
		if (brandList && brandList.length) match.partBrand = { $in: brandList };
		if (conditionList && conditionList.length) match.partCondition = { $in: conditionList };

		if (pricesRange) match.partPrice = { $gte: pricesRange.start, $lte: pricesRange.end };
		if (periodsRange) match.createdAt = { $gte: periodsRange.start, $lte: periodsRange.end };
		if (stockRange) match.partStockCount = { $gte: stockRange.start, $lte: stockRange.end };

		if (text) match.partTitle = { $regex: new RegExp(escapeRegex(text), 'i') };
		if (options) {
			match['$or'] = options.map((ele) => {
				return { [ele]: true };
			});
		}
	}

	public async getAgentParts(memberId: ObjectId, input: AgentPartsInquiry): Promise<Parts> {
		const { partStatus } = input.search;
		if (partStatus === PartStatus.DELETE) throw new BadRequestException(Message.NOT_ALLOWED_REQUEST);

		const match: T = {
			memberId: memberId,
			partStatus: partStatus ?? { $ne: PartStatus.DELETE },
		};
		const sort: T = { [input?.sort ?? 'createdAt']: input?.direction ?? Direction.DESC };

		const result = await this.partModel
			.aggregate([
				{ $match: match },
				{ $sort: sort },
				{
					$facet: {
						list: [
							{ $skip: (input.page - 1) * input.limit },
							{ $limit: input.limit },
							lookupMember,
							{ $unwind: '$memberData' },
						],
						metaCounter: [{ $count: 'total' }],
					},
				},
			])
			.exec();
		if (!result.length) throw new NotFoundException(Message.NO_DATA_FOUND);
		return result[0];
	}

	public async getFavorites(memberId: ObjectId, input: OrdinaryInquiry): Promise<Parts> {
		return await this.likeService.getFavoriteParts(memberId, input);
	}

	public async getVisited(memberId: ObjectId, input: OrdinaryInquiry): Promise<Parts> {
		return await this.viewService.getVisitedParts(memberId, input);
	}

	public async likeTargetPart(memberId: ObjectId, likeRefId: ObjectId): Promise<Part> {
		const target: Part = await this.partModel.findOne({
			_id: likeRefId,
			partStatus: PartStatus.ACTIVE,
		});
		if (!target) throw new NotFoundException(Message.NO_DATA_FOUND);

		const input: LikeInput = {
			memberId: memberId,
			likeRefId: likeRefId,
			likeGroup: LikeGroup.PART,
		};

		const modifier: number = await this.likeService.toggleLike(input);
		const result = await this.partStatsEditor({ _id: likeRefId, targetKey: 'partLikes', modifier: modifier });

		if (modifier > 0 && memberId.toString() !== target.memberId.toString()) {
			const liker = await this.memberService.getMember(null, memberId);
			await this.notificationService.createNotification({
				notificationType: NotificationType.LIKE,
				notificationGroup: NotificationGroup.PART,
				notificationStatus: NotificationStatus.WAIT,
				notificationTitle: `${liker?.memberNick ?? 'SomeOne'} liked your part "${target.partTitle}"!`,
				notificationDesc: target.partTitle,
				authorId: memberId,
				receiverId: target.memberId,
				partId: likeRefId,
			});

			await this.memberService.memberStatsEditer({
				_id: target.memberId,
				targetKey: 'memberNotifications',
				modifier: 1,
			});
		}
		return result;
	}

	/** Client expresses interest in a part → notify admins (in-app + Gmail + Telegram) */
	public async notifyInterest(memberId: ObjectId, partId: ObjectId): Promise<boolean> {
		const target: Part = await this.partModel.findOne({
			_id: partId,
			partStatus: PartStatus.ACTIVE,
		});
		if (!target) throw new NotFoundException(Message.NO_DATA_FOUND);

		/** Claim the row first so a second tap is a no-op — see the bike version. */
		try {
			await this.partInterestModel.create({ memberId: memberId, partId: partId });
		} catch (err: any) {
			if (err?.code === 11000) return true; // the seller already knows
			console.log('Error, PartService.notifyInterest:', err.message);
			throw new InternalServerErrorException(Message.CREATE_FAILED);
		}

		const client = await this.memberService.getMember(null, memberId);
		return await this.notificationService.notifyAdminsPartInterest(client, target);
	}

	private async checkInterestExistence(memberId: ObjectId, partId: ObjectId): Promise<MePartInterested[]> {
		const found = await this.partInterestModel
			.findOne({ memberId: memberId, partId: partId })
			.select('_id')
			.lean()
			.exec();
		return found ? [{ memberId: memberId, partId: partId, myInterest: true }] : [];
	}

	/** ADMIN **/

	public async getAllPartsByAdmin(input: AllPartsInquiry): Promise<Parts> {
		const { partStatus, partLocationList, partCategoryList } = input.search;
		const match: T = {};
		const sort: T = { [input?.sort ?? 'createdAt']: input?.direction ?? Direction.DESC };

		if (partStatus) match.partStatus = partStatus;
		if (partLocationList) match.partLocation = { $in: partLocationList };
		if (partCategoryList) match.partCategory = { $in: partCategoryList };

		const result = await this.partModel
			.aggregate([
				{ $match: match },
				{ $sort: sort },
				{
					$facet: {
						list: [
							{ $skip: (input.page - 1) * input.limit },
							{ $limit: input.limit },
							lookupMember,
							{ $unwind: '$memberData' },
						],
						metaCounter: [{ $count: 'total' }],
					},
				},
			])
			.exec();
		if (!result.length) throw new NotFoundException(Message.NO_DATA_FOUND);

		return result[0];
	}

	public async updatePartByAdmin(input: PartUpdate): Promise<Part> {
		const { partStatus } = input;
		const search: T = { _id: input._id, partStatus: PartStatus.ACTIVE };

		if (partStatus === PartStatus.SOLD) input.soldAt = moment().toDate();
		else if (partStatus === PartStatus.DELETE) input.deletedAt = moment().toDate();

		const result = await this.partModel.findOneAndUpdate(search, input, { new: true }).exec();
		if (!result) throw new NotFoundException(Message.NO_DATA_FOUND);

		if (input.soldAt || input.deletedAt) {
			await this.memberService.memberStatsEditer({
				_id: result.memberId,
				targetKey: 'memberParts',
				modifier: -1,
			});
		}

		return result;
	}

	public async removePartByAdmin(partId: ObjectId): Promise<Part> {
		const search: T = { _id: partId, partStatus: PartStatus.DELETE };
		const result = await this.partModel.findOneAndDelete(search).exec();
		if (!result) throw new InternalServerErrorException(Message.REMOVE_FAILED);

		return result;
	}

	public async partStatsEditor(input: StatisticModifier): Promise<Part> {
		const { _id, targetKey, modifier } = input;
		return this.partModel.findByIdAndUpdate(_id, { $inc: { [targetKey]: modifier } }, { new: true }).exec();
	}
}
