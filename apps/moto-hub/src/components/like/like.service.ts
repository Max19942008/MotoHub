import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, ObjectId } from 'mongoose';
import { Like, MeLiked } from '../../libs/dto/like/like';
import { LikeInput } from '../../libs/dto/like/like.input';
import { T } from '../../libs/types/common';
import { Message } from '../../libs/enums/common.enum';
import { OrdinaryInquiry } from '../../libs/dto/property/property.input';
import { Properties } from '../../libs/dto/property/property';
import { Parts } from '../../libs/dto/part/part';
import { LikeGroup } from '../../libs/enums/like.enum';
import { lookupFavorite, lookupFavoritePart } from '../../libs/config';

@Injectable()
export class LikeService {
  constructor(@InjectModel("Like") private readonly likeModel:Model<Like>, ) {}

  public async toggleLike (input: LikeInput): Promise<number> {
    const search: T = { memberId: input.memberId, likeRefId: input.likeRefId };
    const exist = await this.likeModel.findOne(search).exec();
    let modifier = 1;

    if(exist) {
    await this.likeModel.findOneAndDelete(search).exec();
    modifier = -1;
    } else {
     try{
     await this.likeModel.create(input);
     } catch(err: any) {
       console.log("Error: Servise.modul:", err.message);
       throw new BadRequestException(Message.CREATE_FAILED);
     }
    }
    console.log(`-Like Modifier ${modifier} -`);
    return modifier;
  };
  

  public async checkLikeExistence (input:LikeInput): Promise<MeLiked[]> {
    const {memberId, likeRefId} = input;
    const result = await this.likeModel.findOne({memberId:memberId, likeRefId:likeRefId,}).exec();
   return result ? [{ memberId: memberId, likeRefId: likeRefId, myFavorite: true }] : [];
};


public async getFavoriteProperties (memberId: ObjectId, input: OrdinaryInquiry): Promise<Properties> {
  const {page, limit} = input;
  const match: T = {likeGroup: LikeGroup.PROPERTY, memberId: memberId};

  const data: T = await this.likeModel.aggregate([
    {$match: match},
    {$sort: {updatedAt: -1} },
    {
      $lookup: {
        from: 'properties',
        localField: 'likeRefId',
        foreignField: '_id',
        as: "favorityProperty",
      },
    },
    {$unwind: '$favorityProperty'},
    {$match: {'favorityProperty.propertyStatus': {$ne: 'DELETE'}}},
    {
      $facet: {
        list: [
          {$skip: (page - 1) * limit},
          {$limit: input.limit},
          lookupFavorite,
           {$unwind: '$favorityProperty.memberData'},
        ],
        metaCounter: [{ $count: 'total'}],
      },
    },
  ]).exec();
   
  const result: Properties = { list:[], metaCounter: data[0].metaCounter };
  result.list = data[0].list.map((ele) => ele.favorityProperty);

  return result;
};


public async getFavoriteParts (memberId: ObjectId, input: OrdinaryInquiry): Promise<Parts> {
  const {page, limit} = input;
  const match: T = {likeGroup: LikeGroup.PART, memberId: memberId};

  const data: T = await this.likeModel.aggregate([
    {$match: match},
    {$sort: {updatedAt: -1} },
    {
      $lookup: {
        from: 'parts',
        localField: 'likeRefId',
        foreignField: '_id',
        as: "favoritePart",
      },
    },
    {$unwind: '$favoritePart'},
    {$match: {'favoritePart.partStatus': {$ne: 'DELETE'}}},
    {
      $facet: {
        list: [
          {$skip: (page - 1) * limit},
          {$limit: input.limit},
          lookupFavoritePart,
           {$unwind: '$favoritePart.memberData'},
        ],
        metaCounter: [{ $count: 'total'}],
      },
    },
  ]).exec();

  const result: Parts = { list:[], metaCounter: data[0].metaCounter };
  result.list = data[0].list.map((ele) => ele.favoritePart);

  return result;
};


}

