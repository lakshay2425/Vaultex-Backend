import { reimbursementRepository } from "../repositories/reimbursement.js";

export const listReimbursementsService = (input) =>
  reimbursementRepository.findForExpense(input);

export const createReimbursementService = (input) =>
  reimbursementRepository.createForExpense(input);

export const updateReimbursementService = (input) =>
  reimbursementRepository.updateForExpense(input);

export const deleteReimbursementService = (input) =>
  reimbursementRepository.deleteForExpense(input);
