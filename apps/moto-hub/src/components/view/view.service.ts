import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, ObjectId } from 'mongoose';
import { View } from '../../libs/dto/view/view';
import { ViewInput } from '../../libs/dto/view/view.input';
import { T } from '../../libs/types/common';
// import { Properties } from '../../libs/dto/property/property';
// import { OrdinaryInquiry } from '../../libs/dto/property/property.input';
import { ViewGroup } from '../../libs/enums/view.enum';
import { lookupVisit, lookupVisitPart } from '../../libs/config';
import { Properties } from '../../libs/dto/property/property';
import { Parts } from '../../libs/dto/part/part';
import { OrdinaryInquiry } from '../../libs/dto/property/property.input';
// import { lookupVisit } from '../../libs/config';

@Injectable()
export class ViewService {
  constructor(@InjectModel("View") private readonly viewModel:Model<View>) {}

  public async recordView (input: ViewInput): Promise<View | null> {
    const viewExist = await this.checkViewExistence(input);
    if(!viewExist) {
      console.log("-New view Insert-");
      return this.viewModel.create(input);
    } else  return null;
  }

  private async checkViewExistence (input:ViewInput):Promise<View> {
    const { memberId,viewRefId } = input;
    const search: T = {memberId:memberId, viewRefId: viewRefId};
    return await this.viewModel.findOne(search).exec();
  }


  public async getVisitedProperties (memberId: ObjectId, input: OrdinaryInquiry): Promise<Properties> {
    const {page, limit} = input;
    const match: T = {viewGroup: ViewGroup.PROPERTY, memberId: memberId};
  
    const data: T = await this.viewModel.aggregate([
      {$match: match},
      {$sort: {updatedAt: -1} },
      {
        $lookup: {
          from: 'properties',
          localField: 'viewRefId',
          foreignField: '_id',
          as: "visitedProperty",
        },
      },
      {$unwind: '$visitedProperty'},
      {$match: {'visitedProperty.propertyStatus': {$ne: 'DELETE'}}},
      {
        $facet: {
          list: [
            {$skip: (page - 1) * limit},
            {$limit: input.limit},
            lookupVisit,
             {$unwind: '$visitedProperty.memberData'},
          ],
          metaCounter: [{ $count: 'total'}],
        },
      },
    ]).exec();
     
    const result: Properties = { list:[], metaCounter: data[0].metaCounter };
    result.list = data[0].list.map((ele) => ele.visitedProperty);

    return result;
  }


  public async getVisitedParts (memberId: ObjectId, input: OrdinaryInquiry): Promise<Parts> {
    const {page, limit} = input;
    const match: T = {viewGroup: ViewGroup.PART, memberId: memberId};

    const data: T = await this.viewModel.aggregate([
      {$match: match},
      {$sort: {updatedAt: -1} },
      {
        $lookup: {
          from: 'parts',
          localField: 'viewRefId',
          foreignField: '_id',
          as: "visitedPart",
        },
      },
      {$unwind: '$visitedPart'},
      {$match: {'visitedPart.partStatus': {$ne: 'DELETE'}}},
      {
        $facet: {
          list: [
            {$skip: (page - 1) * limit},
            {$limit: input.limit},
            lookupVisitPart,
             {$unwind: '$visitedPart.memberData'},
          ],
          metaCounter: [{ $count: 'total'}],
        },
      },
    ]).exec();

    const result: Parts = { list:[], metaCounter: data[0].metaCounter };
    result.list = data[0].list.map((ele) => ele.visitedPart);

    return result;
  }

}
