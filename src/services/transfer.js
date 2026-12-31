import { transferRepository } from "../repositories/transfer.js";

export const createTransferService = (input) =>
  transferRepository.create(input);

export const reverseTransferService = (input) =>
  transferRepository.reverse(input);

export const listTransfersService = (input) =>
  transferRepository.findPageForUser(input);
