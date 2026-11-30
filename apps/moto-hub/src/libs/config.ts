import { ObjectId } from 'bson';
import { BadRequestException } from '@nestjs/common';

export const availableAgentSorts = ['createdAt', 'updatedAt', 'memberLikes', 'memberViews', 'memberRank'];
export const availableMemberSorts = ['createdAt', 'updatedAt', 'memberLikes', 'memberViews'];
export const availableOptions = ['propertyBarter', 'propertyRent'];
export const availablePropertySorts = [
	'createdAt',
	'updatedAt',
	'propertyLikes',
	'propertyViews',
	'propertyRank',
	'propertyPrice',
];
export const availableBoardArticleSorts = ['createdAt', 'updatedAt', 'articleLikes', 'articleViews'];
export const availableCommentSorts = ['createdAt', 'updatedAt'];
export const availablePartOptions = ['partBarter'];
export const availablePartSorts = [
	'createdAt',
	'updatedAt',
	'partLikes',
	'partViews',
	'partRank',
	'partPrice',
];

/** IMAGE CONFIGURATION  **/
import { v4 as uuidv4 } from 'uuid';
import * as path from 'path';
import * as fs from 'fs';
import { v2 as cloudinary } from 'cloudinary';
import { T } from './types/common';

import { Transform, TransformCallback } from 'stream';
import { pipeline } from 'stream/promises';

export const validMimeTypes = ['image/png', 'image/jpg', 'image/jpeg'];

/**
 * The extension comes from the validated mime type, never from the client's
 * filename. Keeping the client's extension let `x.html` sent as `image/png` be
 * stored as .html and served by express.static as a page on the API domain
 * (stored XSS).
 */
const MIME_EXTENSIONS: Record<string, string> = {
	'image/png': '.png',
	'image/jpg': '.jpg',
	'image/jpeg': '.jpg',
};
export const getSerialForImage = (mimetype: string) => {
	const ext = MIME_EXTENSIONS[mimetype];
	if (!ext) throw new Error('Unsupported image type');
	return uuidv4() + ext;
};

/** The declared mime type is client-controlled, so check the file's real
 *  signature: PNG 89 50 4E 47 0D 0A 1A 0A, JPEG FF D8 FF. */
const isImageSignature = (head: Buffer, mimetype: string): boolean => {
	if (mimetype === 'image/png') {
		return head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
	}
	return head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
};

/** Pass-through stream that fails unless the first bytes match the mime type. */
const imageSignatureCheck = (mimetype: string): Transform => {
	let head = Buffer.alloc(0);
	let checked = false;
	return new Transform({
		transform(chunk: Buffer, _enc, cb: TransformCallback) {
			if (checked) return cb(null, chunk);
			head = Buffer.concat([head, chunk]);
			if (head.length < 8) return cb();
			checked = true;
			if (!isImageSignature(head, mimetype)) return cb(new Error('File content is not a valid image'));
			cb(null, head);
		},
		flush(cb: TransformCallback) {
			if (checked) return cb();
			if (!isImageSignature(head, mimetype)) return cb(new Error('File content is not a valid image'));
			cb(null, head);
		},
	});
};

/**
 * createWriteStream will not create parent folders. When the parts module was
 * added nobody made `uploads/part` on the server, so every part image failed to
 * write — silently, because the uploader logs per-file errors and returns the
 * survivors. Creating the folder on demand means a new target never needs a
 * manual mkdir in production again.
 *
 * `target` is already restricted to [a-zA-Z0-9_-] by the resolver, so it cannot
 * escape the uploads directory.
 */
export const ensureUploadDir = (target: string): string => {
	const dir = path.join('uploads', target);
	if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
	return dir;
};

/**
 * Render's disk is wiped on every restart, so with CLOUDINARY_URL set images go
 * to Cloudinary instead. The public_id mirrors the old relative path
 * (`uploads/<target>/<uuid>`) and we still return `uploads/<target>/<uuid>.<ext>`,
 * so stored values keep their shape and the frontend only swaps its base URL
 * to `https://res.cloudinary.com/<cloud>/image/upload`.
 * Without CLOUDINARY_URL (local dev) files are written to ./uploads as before.
 */
export const saveImage = async (stream: NodeJS.ReadableStream, target: string, mimetype: string): Promise<string> => {
	const imageName = getSerialForImage(mimetype);

	if (!process.env.CLOUDINARY_URL) {
		const url = `${ensureUploadDir(target)}/${imageName}`;
		try {
			await pipeline(stream, imageSignatureCheck(mimetype), fs.createWriteStream(url));
		} catch (err) {
			/** Never leave a half-written or rejected file behind in ./uploads. */
			fs.promises.unlink(url).catch(() => undefined);
			throw err;
		}
		return url;
	}

	const url = path.posix.join('uploads', target, imageName);
	const publicId = url.slice(0, -path.extname(url).length || undefined);
	await new Promise((resolve, reject) => {
		const upload = cloudinary.uploader.upload_stream(
			{ public_id: publicId, resource_type: 'image', overwrite: false },
			(err, res) => (err ? reject(err) : resolve(res)),
		);
		pipeline(stream, imageSignatureCheck(mimetype), upload).catch(reject);
	});
	return url;
};

/** User search text goes into a Mongo $regex. Escape it so "(" cannot crash the
 *  query and a crafted pattern cannot pin the CPU (ReDoS); cap the length too. */
export const escapeRegex = (text: string): string =>
	String(text).slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A malformed id from a client is a 400, not a BSON crash reported as a 500. */
export const shapeIntoMongoObjectId = (target: any) => {
	if (typeof target !== 'string') return target;
	if (!ObjectId.isValid(target)) throw new BadRequestException('Invalid id');
	return new ObjectId(target);
};

export const lookupAuthMemberLiked = (memberId: T, targetRefId: string = '$_id') => {
	return {
		$lookup: {
			from: 'likes',
			let: {
				localLikeRefId: targetRefId,
				localMemberId: memberId,
				localMyFavorite: true,
			},
			pipeline: [
				{
					$match: {
						$expr: {
							$and: [{ $eq: ['$likeRefId', '$$localLikeRefId'] }, { $eq: ['$memberId', '$$localMemberId'] }],
						},
					},
				},
				{
					$project: {
						_id: 0,
						memberId: 1,
						likeRefId: 1,
						myFavorite: '$$localMyFavorite',
					},
				},
			],
			as: 'meLiked',
		},
	};
};

interface LookupAuthMemberFollowed {
	followerId: T;
	followingId: string;
}

export const lookupAuthMemberFollowed = (input: LookupAuthMemberFollowed) => {
	const { followerId, followingId } = input;
	return {
		$lookup: {
			from: 'follows',
			let: {
				localFollowerId: followerId,
				localFollowingId: followingId,
				localMyFavorite: true,
			},
			pipeline: [
				{
					$match: {
						$expr: {
							$and: [{ $eq: ['$followerId', '$$localFollowerId'] }, { $eq: ['$followingId', '$$localFollowingId'] }],
						},
					},
				},
				{
					$project: {
						_id: 0,
						followerId: 1,
						followingId: 1,
						myFollowing: '$$localMyFavorite',
					},
				},
			],
			as: 'meFollowed',
		},
	};
};

/**
 * Drops blocked members' content out of a list query. Combines with an existing
 * memberId filter instead of overwriting it, so "this agent's listings" and
 * "not from anyone I blocked" can both apply.
 */
export const applyBlockFilter = (match: T, blockedIds: T[]): void => {
	if (!blockedIds?.length) return;
	match.memberId = match.memberId ? { $eq: match.memberId, $nin: blockedIds } : { $nin: blockedIds };
};

export const lookupMember = {
	$lookup: {
		from: 'members',
		localField: 'memberId',
		foreignField: '_id',
		as: 'memberData',
	},
};

export const lookupFollowingData = {
	$lookup: {
		from: 'members',
		localField: 'followingId',
		foreignField: '_id',
		as: 'followingData',
	},
};

export const lookupFollowerData = {
	$lookup: {
		from: 'members',
		localField: 'followerId',
		foreignField: '_id',
		as: 'followerData',
	},
};

export const lookupFavorite = {
	$lookup: {
		from: 'members',
		localField: 'favorityProperty.memberId',
		foreignField: '_id',
		as: 'favorityProperty.memberData',
	},
};

export const lookupVisit = {
	$lookup: {
		from: 'members',
		localField: 'visitedProperty.memberId',
		foreignField: '_id',
		as: 'visitedProperty.memberData',
	},
};

export const lookupFavoritePart = {
	$lookup: {
		from: 'members',
		localField: 'favoritePart.memberId',
		foreignField: '_id',
		as: 'favoritePart.memberData',
	},
};

export const lookupVisitPart = {
	$lookup: {
		from: 'members',
		localField: 'visitedPart.memberId',
		foreignField: '_id',
		as: 'visitedPart.memberData',
	},
};