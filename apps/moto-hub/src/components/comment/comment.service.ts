import { BadRequestException, Injectable, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, ObjectId } from 'mongoose';
import { MemberService } from '../member/member.service';
import { ViewService } from '../view/view.service';
import { PropertyService } from '../property/property.service';
import { PartService } from '../part/part.service';
import { Direction, Message } from '../../libs/enums/common.enum';
import { CommentGroup, CommentStatus } from '../../libs/enums/comment.enum';
import { BoardArticleService } from '../board-article/board-article.service';
import { T } from '../../libs/types/common';
import { applyBlockFilter, lookupMember } from '../../libs/config';
import { CommentInput, CommentsInquiry } from '../../libs/dto/comment/comment.input';
import { CommentUpdate } from '../../libs/dto/comment/comment.update';
import { Comments,Comment } from '../../libs/dto/comment/comment';

@Injectable()
export class CommentService {
  constructor(@InjectModel('Comment') private readonly commentModel:Model<Comment>,
  private readonly memberService: MemberService,
  private readonly viewService: ViewService,
  private readonly propertyService: PropertyService,
  private readonly partService: PartService,
  private readonly boardArticleService: BoardArticleService
) {}

  public async createComment(memberId: ObjectId, input: CommentInput):Promise<Comment>{
    input.memberId = memberId;
    let result = null;
    try{
     result = await this.commentModel.create(input);
    }catch(err: any) {
      console.log('Error: ServiceModule:',err.message);
      throw new BadRequestException(Message.CREATE_FAILED);
    }

    await this.commentCounterEditor(input.commentGroup, input.commentRefId, 1);

    if(!result) throw new InternalServerErrorException(Message.CREATE_FAILED);

    return result;
  };

  

  public async updateComment(memberId: ObjectId, input: CommentUpdate):Promise<Comment> {
    const { _id} = input;
    /** Was missing `await`: result was a Promise, so the !result check never fired. */
    const result = await this.commentModel.findOneAndUpdate(
      { _id: _id, memberId: memberId, commentStatus:CommentStatus.ACTIVE }, 
      input, 
      {
         new: true 
        }, 
      ).exec();

  if(!result) throw new InternalServerErrorException(Message.UPDATE_FAILED);

  return result;
  };


  public async getComments(memberId: ObjectId, input: CommentsInquiry): Promise<Comments> {
    const { commentRefId } = input.search;
    const match: T = { commentRefId: commentRefId, commentStatus: CommentStatus.ACTIVE };
    const sort: T = { [input?.sort ?? 'createdAt']: input?.direction ?? Direction.DESC };

    applyBlockFilter(match, await this.memberService.getBlockedMemberIds(memberId));

    const result: Comments[] = await this.commentModel.aggregate([
        { $match: match },
        { $sort: sort },
        {
            $facet: {
                list: [
                    { $skip: (input.page - 1) * input.limit },
                    { $limit: input.limit },
                    // ME LIKED
                    lookupMember,
                    { $unwind: '$memberData' },
                ],
                metaCounter: [{ $count: 'total' }],
            },
        },
    ]).exec();

    if (!result.length) throw new NotFoundException(Message.NO_DATA_FOUND);
    return result[0];
};


public async removeCommentByAdmin(commentId: ObjectId): Promise<Comment> {
  const result = await this.commentModel.findByIdAndDelete(commentId).exec();
  if(!result) throw new InternalServerErrorException(Message.REMOVE_FAILED);
  /** Keep the target's comment counter in step; it was only ever incremented. */
  if (result.commentStatus === CommentStatus.ACTIVE) {
    await this.commentCounterEditor(result.commentGroup, result.commentRefId, -1).catch((err) =>
      console.log('commentCounterEditor err:', err?.message),
    );
  }
  return result;
};

/** One place that maps a comment group to the counter it moves. */
private async commentCounterEditor(group: CommentGroup, refId: ObjectId, modifier: number): Promise<void> {
  switch (group) {
    case CommentGroup.PROPERTY:
      await this.propertyService.propertyStatsEditor({ _id: refId, targetKey: 'propertyComments', modifier });
      break;
    case CommentGroup.PART:
      await this.partService.partStatsEditor({ _id: refId, targetKey: 'partComments', modifier });
      break;
    case CommentGroup.ARTICLE:
      await this.boardArticleService.boardArticleStatsEditor({ _id: refId, targetKey: 'articleComments', modifier });
      break;
    case CommentGroup.MEMBER:
      await this.memberService.memberStatsEditer({ _id: refId, targetKey: 'memberComments', modifier });
      break;
  }
};


}
