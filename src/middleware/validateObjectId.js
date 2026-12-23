import * as z from 'zod'
import createHttpError from 'http-errors'


const objectIdSchema = z.string().refine((val) => /^[0-9a-f]{24}$/i.test(val), {
  message: 'Invalid ObjectId format',
})


export const validateObjectId = ({paramName, type}) => {
    return async (req, res, next) => {
        const ObjectId = req[type][paramName];
        if(!ObjectId) return next(createHttpError(400, `Missing objectId`));
        const result = objectIdSchema.safeParse(ObjectId);

        if(!result.success) {
            return res.status(400).json({error: `Invalid Input`});
        }
        req.transactionId = result.data;
        next();
    } 
}
