import { BadRequestException, Injectable, InternalServerErrorException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, ObjectId } from 'mongoose';
import { BoardArticle, BoardArticles } from '../../libs/dto/board-article/board-article';
import { AllBoardArticlesInquiry, BoardArticleInput, BoardArticlesInquiry } from '../../libs/dto/board-article/board-article.input';
import { Direction, Message } from '../../libs/enums/common.enum';
import { MemberService } from '../member/member.service';
import { ViewService } from '../view/view.service';
import { StatisticModifier, T } from '../../libs/types/common';
import { BoardArticleStatus } from '../../libs/enums/board-article.enum';
import { ViewGroup } from '../../libs/enums/view.enum';
import { BoardArticleUpdate } from '../../libs/dto/board-article/board-article.update';
import { applyBlockFilter, escapeRegex, lookupAuthMemberLiked, lookupMember, shapeIntoMongoObjectId } from '../../libs/config';
import { LikeService } from '../like/like.service';
import { LikeInput } from '../../libs/dto/like/like.input';
import { LikeGroup } from '../../libs/enums/like.enum';
import { NotificationService } from '../notification/notification.service';
import { NotificationGroup, NotificationStatus, NotificationType } from '../../libs/enums/notification.enum';



@Injectable()
export class BoardArticleService {
   constructor(@InjectModel('BoardArticle') private readonly boardArticleModel:Model<BoardArticle>,
   private readonly memberService: MemberService,
    private readonly viewService: ViewService,
    private likeService: LikeService,
    private readonly notificationService: NotificationService,
  ){}

   public async createBoardArticle(input: BoardArticleInput, memberId: ObjectId): Promise<BoardArticle> {
   input.memberId = memberId;
   try {
    const result = await this.boardArticleModel.create(input);
    await this.memberService.memberStatsEditer({
      _id: memberId,
      targetKey: 'memberArticles',
      modifier: 1,
    });
    return result

   } catch(err: any) {
    console.log('Error, ServiceModel:', err.message);
    throw new BadRequestException(Message.CREATE_FAILED);
   }
   };



   public async  getBoardArticle(memberId: ObjectId, articleId: ObjectId): Promise<BoardArticle> {
    const search: T = { _id: articleId, articleStatus:BoardArticleStatus.ACTIVE};

    const targetBoardArticle: BoardArticle = await this.boardArticleModel.findOne(search).lean().exec();
    if (!targetBoardArticle) throw new InternalServerErrorException(Message.NO_DATA_FOUND);

    if (memberId) {
      const viewInput = { memberId: memberId, viewRefId: articleId, viewGroup: ViewGroup.ARTICLE };
      const newView = await this.viewService.recordView(viewInput);
      if(newView) {
        await this.boardArticleStatsEditor({_id: articleId, targetKey: 'articleViews', modifier: 1});
        targetBoardArticle.articleViews ++;
      }
      // meliked
       const LikeInput = { memberId: memberId, likeRefId: articleId, likeGroup: LikeGroup.PROPERTY};
       targetBoardArticle.meLiked = await this.likeService.checkLikeExistence(LikeInput);
    }
    targetBoardArticle.memberData = await this.memberService.getMemberForDisplay(targetBoardArticle.memberId);
    return targetBoardArticle;
   };


   public async updateBoardArticle(memberId: ObjectId, input: BoardArticleUpdate): Promise<BoardArticle> {
    const { _id, articleStatus } = input;

    const result = await this.boardArticleModel
        .findOneAndUpdate({ _id: _id, memberId: memberId, articleStatus: BoardArticleStatus.ACTIVE }, input, { new: true })
        .exec();

    if (!result) throw new InternalServerErrorException(Message.UPDATE_FAILED);

    if (articleStatus === BoardArticleStatus.DELETE) {
        await this.memberService.memberStatsEditer({
            _id: memberId,
            targetKey: 'memberArticles',
            modifier: -1,
        });
    }
    return result;
};



public async getBoardArticles(memberId: ObjectId, input: BoardArticlesInquiry): Promise<BoardArticles> {
    const { articleCategory, text  } = input.search;
    const match: T = { articleStatus: BoardArticleStatus.ACTIVE };
    const sort: T = { [input?.sort ?? 'createdAt']: input?.direction ?? Direction.DESC};

    if (articleCategory) match.articleCategory = articleCategory;
    if (text) match.articleTitle = { $regex: new RegExp(escapeRegex(text), 'i') };
    if (input.search?.memberId)
        match.memberId = shapeIntoMongoObjectId(input.search.memberId);
    applyBlockFilter(match, await this.memberService.getBlockedMemberIds(memberId));
        console.log('match:', match);

    const result = await this.boardArticleModel.aggregate([
        { $match: match },
        { $sort: sort },
        {
            $facet: {
                list: [
                    { $skip: (input.page - 1) * input.limit },
                    { $limit: input.limit },
                    /** ME LIKED **/
                     lookupAuthMemberLiked(memberId),
                    lookupMember,
                    { $unwind: '$memberData' },
                ],
                metaCounter: [{ $count: 'total' }],
            },
        },
    ]).exec();

    if (!result.length) throw new InternalServerErrorException(Message.NO_DATA_FOUND);
    return result[0];
};


public async likeTargetArticle( memberId: ObjectId, likeRefId: ObjectId):Promise<BoardArticle> {
    const target: BoardArticle = await this.boardArticleModel.findOne({_id: likeRefId, articleStatus:BoardArticleStatus.ACTIVE});
    if(!target) throw new InternalServerErrorException(Message.NO_DATA_FOUND);

    const input: LikeInput = {
      memberId: memberId,
      likeRefId: likeRefId,
      likeGroup: LikeGroup.ARTICLE,
    };

  
  const modifier: number = await this.likeService.toggleLike(input);
  const result = await this.boardArticleStatsEditor({_id: likeRefId, targetKey: 'articleLikes', modifier: modifier});

  if (modifier > 0 && memberId.toString() !== target.memberId.toString()) {
    const liker = await this.memberService.getMember(null, memberId);
    await this.notificationService.createNotification({
      notificationType: NotificationType.LIKE,
      notificationGroup: NotificationGroup.ARTICLE,
      notificationStatus: NotificationStatus.WAIT,
      notificationTitle: `${liker?.memberNick ?? 'SomeOne'} "${target.articleTitle}" article liked!`,
      notificationDesc: target.articleTitle,
      authorId: memberId,
      receiverId: target.memberId,
      articleId: likeRefId,
    });
    await this.memberService.memberStatsEditer({
      _id: target.memberId,
      targetKey: 'memberNotifications',
      modifier: 1,
    });
  }
  return result;
  
   };



public async getAllBoardArticlesByAdmin(input: AllBoardArticlesInquiry): Promise<BoardArticles> {
  const { articleStatus, articleCategory} = input.search;
  const match: T = {};
  const sort = {[input?.sort ?? 'createdAt']: input?.direction ?? Direction.DESC};

  if (articleStatus) match.articleStatus = articleStatus;
  if (articleCategory) match.articleCategory = articleCategory;

  const result = await this.boardArticleModel
    .aggregate([
      { $match: match },
      { $sort: sort },
      {
        $facet: {
          list: [
          {$skip: (input.page - 1) * input.limit},
          {$limit: input.limit},
          lookupMember,
          {$unwind:'$memberData'},
          ],
         metaCounter: [{$count: 'total'}]
        },
      },
    ])
    .exec();

  if (!result.length) throw new InternalServerErrorException(Message.NO_DATA_FOUND);
  return result[0];
};


   public async updateBoardArticleByAdmin(input: BoardArticleUpdate): Promise<BoardArticle> {
    const {_id, articleStatus} = input; 

    const result = await this.boardArticleModel
        .findOneAndUpdate({ _id: _id, articleStatus: BoardArticleStatus.ACTIVE }, input, { new: true })
        .exec();

    if (!result) throw new InternalServerErrorException(Message.UPDATE_FAILED);

    if (articleStatus === BoardArticleStatus.DELETE) {
        await this.memberService.memberStatsEditer({
            _id: result.memberId,
            targetKey: 'memberArticles',
            modifier: -1,
        });
    }
    return result;
};


public async removeBoardArticleByAdmin(articleId: ObjectId): Promise<BoardArticle> {
  const search: T = { _id: articleId, articleStatus: BoardArticleStatus.DELETE};
  const result = await this.boardArticleModel.findOneAndDelete(search).exec();
  if (!result) throw new InternalServerErrorException(Message.REMOVE_FAILED);
  
  return result;
};


   public async boardArticleStatsEditor(input: StatisticModifier): Promise<BoardArticle> {
    const { _id, targetKey, modifier} = input;
    return await this.boardArticleModel.findByIdAndUpdate(
    _id, { $inc: { [targetKey]: modifier }}, { new: true },
    ).exec();
   };


}
