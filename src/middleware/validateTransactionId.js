import * as z from 'zod';
import createHttpError from 'http-errors';

const transactionIdSchema = z.string().regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    'Invalid UUIDv7 transaction ID',
);

export const validateTransactionId = ({paramName,type}) => (req,res,next) => {
    const value=req[type]?.[paramName];
    if(!value)return next(createHttpError(400,'Missing transaction ID'));
    const result=transactionIdSchema.safeParse(value);
    if(!result.success)return res.status(400).json({error:'Invalid Input'});
    req.transactionId=result.data.toLowerCase();
    return next();
};
