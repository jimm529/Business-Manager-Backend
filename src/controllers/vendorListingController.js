import mongoose from 'mongoose';
import Lot, { generateFallbackLotId } from '../models/Lot.js';
import Vendor from '../models/Vendor.js';
import ListingOption from '../models/ListingOption.js';
import MaterialTemplate from '../models/MaterialTemplate.js';

/**
 * Helper: Resolve vendor record for authenticated user
 */
async function getVendorForUser(req) {
  // The auth middleware already resolved the vendor linked to this user (by link, user or secure email)
  if (req.vendor) return req.vendor;
  if (req.user?.vendor) return Vendor.findById(req.user.vendor);
  return null;
}

/**
 * Helper: Generate guaranteed-unique formal Lot ID (e.g., LOT-M9X2K1-A4F9B2)
 */
async function generateUniqueLotId(prefix = 'LOT') {
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = generateFallbackLotId(prefix);
    const exists = await Lot.exists({ lotId: candidate });
    if (!exists) return candidate;
  }
  return generateFallbackLotId(prefix);
}

function isDuplicateLotIdError(error) {
  return error?.code === 11000 && (error?.keyPattern?.lotId || String(error?.message || '').includes('lotId_1'));
}

/**
 * @desc    Get listing dropdown options (Material types, Packaging types, Incoterms)
 * @route   GET /api/vendor-portal/listings/options
 * @access  Private (Vendor only)
 */
export const getListingOptions = async (req, res, next) => {
  try {
    const allOptions = await ListingOption.find({ isActive: true }).sort({ sortOrder: 1, label: 1 });

    const materialTypes = allOptions
      .filter((o) => o.category === 'material_type')
      .map((o) => ({
        value: o.value,
        label: o.label,
        description: o.description,
        defaultPurity: o.defaultPurity,
      }));

    const packagingTypes = allOptions
      .filter((o) => o.category === 'packaging_type')
      .map((o) => ({
        value: o.value,
        label: o.label,
        description: o.description,
      }));

    const incoterms = allOptions
      .filter((o) => o.category === 'incoterm')
      .map((o) => ({
        value: o.value,
        label: o.label,
        description: o.description,
      }));

    const regions = allOptions
      .filter((o) => o.category === 'region')
      .map((o) => ({
        value: o.value,
        label: o.label,
      }));

    return res.status(200).json({
      success: true,
      data: {
        materialTypes,
        packagingTypes,
        incoterms,
        regions,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Get suggested previous pickup locations for this vendor
 * @route   GET /api/vendor-portal/listings/locations
 * @access  Private (Vendor only)
 */
export const getVendorLocations = async (req, res, next) => {
  try {
    const vendor = await getVendorForUser(req);
    if (!vendor) {
      return res.status(404).json({ success: false, message: 'Vendor profile not found.' });
    }

    const locations = new Set();
    if (vendor.headquartersAddress) locations.add(vendor.headquartersAddress);
    if (vendor.location) locations.add(vendor.location);
    if (vendor.facilityLocation) locations.add(vendor.facilityLocation);

    // Collect from previous lots
    const previousLots = await Lot.find({ vendor: vendor._id }).select('location pickupLocation').limit(20);
    for (const lot of previousLots) {
      if (lot.pickupLocation) locations.add(lot.pickupLocation);
      if (lot.location) locations.add(lot.location);
    }

    return res.status(200).json({
      success: true,
      data: Array.from(locations).filter(Boolean),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Get templates / cloneable listings for this vendor
 * @route   GET /api/vendor-portal/listings/templates
 * @access  Private (Vendor only)
 */
export const getListingTemplates = async (req, res, next) => {
  try {
    const vendor = await getVendorForUser(req);
    if (!vendor) {
      return res.status(404).json({ success: false, message: 'Vendor profile not found.' });
    }

    const { search } = req.query;
    const query = {
      vendor: vendor._id,
      isDraft: { $ne: true },
    };

    if (search && search.trim()) {
      const regex = new RegExp(search.trim(), 'i');
      query.$or = [{ title: regex }, { material: regex }, { materialType: regex }, { lotId: regex }];
    }

    const templates = await Lot.find(query)
      .sort({ createdAt: -1 })
      .limit(10)
      .select(
        'lotId title material materialType description leadPurity purityGrade quantity quantityMT packagingType location pickupLocation shippingTerms askingPricePerKg pricePerKg'
      );

    const formatted = templates.map((t) => ({
      _id: t._id,
      lotId: t.lotId,
      title: t.title,
      material: t.material || t.materialType,
      materialType: t.materialType || t.material,
      purityGrade: t.purityGrade ?? t.leadPurity ?? 99.5,
      quantityMT: t.quantityMT ?? t.quantity ?? 25,
      packagingType: t.packagingType || 'Steel Strapped Bundles',
      pickupLocation: t.pickupLocation || t.location,
      shippingTerms: t.shippingTerms?.termType || 'EXW',
      askingPricePerKg: t.askingPricePerKg ?? t.pricePerKg ?? 2.15,
      refLabel: `${t.material || t.materialType || 'Lead Batch'} - ${t.purityGrade ?? t.leadPurity ?? 99.5}% (Ref: ${t.lotId})`,
    }));

    return res.status(200).json({
      success: true,
      data: formatted,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Get the Material Templates Library (pre-configured templates + filter categories)
 * @route   GET /api/vendor-portal/listings/material-templates
 * @access  Private (Vendor only)
 */
export const getMaterialTemplates = async (req, res, next) => {
  try {
    const [templates, categoryOptions] = await Promise.all([
      MaterialTemplate.find({ isActive: true }).sort({ sortOrder: 1, title: 1 }).lean(),
      ListingOption.find({ category: 'template_category', isActive: true }).sort({ sortOrder: 1, label: 1 }).lean(),
    ]);

    return res.status(200).json({
      success: true,
      data: {
        categories: categoryOptions.map((c) => ({ value: c.value, label: c.label })),
        templates: templates.map((t) => ({
          _id: t._id,
          title: t.title,
          category: t.category,
          badge: t.badge,
          badgeTone: t.badgeTone,
          tags: t.tags,
          description: t.description,
          imageUrl: t.imageUrl,
          minQuantityKg: t.minQuantityKg,
          materialType: t.materialType,
          purityGrade: t.purityGrade,
          packagingType: t.packagingType,
        })),
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Get active draft listing for the vendor
 * @route   GET /api/vendor-portal/listings/draft
 * @access  Private (Vendor only)
 */
export const getActiveDraft = async (req, res, next) => {
  try {
    const vendor = await getVendorForUser(req);
    if (!vendor) {
      return res.status(404).json({ success: false, message: 'Vendor profile not found.' });
    }

    const draft = await Lot.findOne({
      vendor: vendor._id,
      isDraft: true,
    }).sort({ updatedAt: -1 });

    return res.status(200).json({
      success: true,
      data: draft || null,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Save or update a draft listing
 * @route   POST /api/vendor-portal/listings/draft
 * @access  Private (Vendor only)
 */
export const saveDraft = async (req, res, next) => {
  try {
    const vendor = await getVendorForUser(req);
    if (!vendor) {
      return res.status(404).json({ success: false, message: 'Vendor profile not found.' });
    }

    const {
      draftId,
      materialType,
      purityGrade,
      quantityMT,
      packagingType,
      labAnalysis,
      pickupLocation,
      availabilityDate,
      shippingTerms,
      askingPricePerKg,
      certificationAccepted,
      draftStep = 1,
      title,
      description,
      region,
    } = req.body;
    // Region is validated on publish; drafts just keep what was chosen
    const draftRegion = typeof region === 'string' ? region.trim() : undefined;

    const resolvedMaterial = materialType || 'Lead Batch';
    const resolvedTitle = title || `${quantityMT || 25} MT ${resolvedMaterial}`;
    const resolvedPurity = purityGrade !== undefined && purityGrade !== null && purityGrade !== '' ? Number(purityGrade) : 99.5;
    const resolvedQuantity = quantityMT !== undefined && quantityMT !== null && quantityMT !== '' ? Number(quantityMT) : 25;
    const resolvedPrice = askingPricePerKg !== undefined && askingPricePerKg !== null && askingPricePerKg !== '' ? Number(askingPricePerKg) : 2.0;

    let draft = null;

    if (draftId && mongoose.isValidObjectId(draftId)) {
      // Find existing draft owned strictly by this vendor
      draft = await Lot.findOne({
        _id: draftId,
        vendor: vendor._id,
        isDraft: true,
      });
    }

    if (!draft) {
      // Check if any existing active draft exists
      draft = await Lot.findOne({
        vendor: vendor._id,
        isDraft: true,
      }).sort({ updatedAt: -1 });
    }

    if (draft) {
      draft.title = resolvedTitle;
      draft.material = resolvedMaterial;
      draft.materialType = resolvedMaterial;
      draft.description = description || draft.description || 'Draft material batch definition.';
      draft.leadPurity = resolvedPurity;
      draft.purityGrade = resolvedPurity;
      draft.quantity = resolvedQuantity;
      draft.quantityMT = resolvedQuantity;
      draft.pricePerKg = resolvedPrice;
      draft.askingPricePerKg = resolvedPrice;
      draft.packagingType = packagingType || draft.packagingType || 'Steel Strapped Bundles';
      draft.location = pickupLocation || draft.location || vendor.location || 'Bhiwandi Facility Yard #3, Maharashtra';
      draft.pickupLocation = pickupLocation || draft.pickupLocation || vendor.location || 'Bhiwandi Facility Yard #3, Maharashtra';
      if (draftRegion !== undefined) draft.region = draftRegion;
      draft.certificationAccepted = Boolean(certificationAccepted);
      draft.draftStep = Number(draftStep) || 1;
      draft.isDraft = true;
      draft.status = 'draft';

      if (labAnalysis && typeof labAnalysis === 'object') {
        draft.labAnalysis = {
          fileUrl: labAnalysis.fileUrl || '',
          fileName: labAnalysis.fileName || '',
          fileSize: Number(labAnalysis.fileSize) || 0,
          mimeType: labAnalysis.mimeType || '',
          uploadedAt: labAnalysis.uploadedAt || new Date(),
        };
      }

      if (availabilityDate) {
        draft.availabilityDate = new Date(availabilityDate);
        if (!draft.shippingTerms) draft.shippingTerms = {};
        draft.shippingTerms.availablePickupDate = new Date(availabilityDate);
      }

      if (shippingTerms) {
        if (!draft.shippingTerms) draft.shippingTerms = {};
        draft.shippingTerms.termType = shippingTerms;
      }

      await draft.save();
    } else {
      // Create new draft
      const draftLotId = await generateUniqueLotId('DRAFT');
      draft = await Lot.create({
        lotId: draftLotId,
        title: resolvedTitle,
        material: resolvedMaterial,
        materialType: resolvedMaterial,
        description: description || 'Draft material batch definition.',
        vendor: vendor._id,
        leadPurity: resolvedPurity,
        purityGrade: resolvedPurity,
        quantity: resolvedQuantity,
        quantityMT: resolvedQuantity,
        pricePerKg: resolvedPrice,
        askingPricePerKg: resolvedPrice,
        packagingType: packagingType || 'Steel Strapped Bundles',
        location: pickupLocation || vendor.location || 'Bhiwandi Facility Yard #3, Maharashtra',
        pickupLocation: pickupLocation || vendor.location || 'Bhiwandi Facility Yard #3, Maharashtra',
        region: draftRegion || '',
        certificationAccepted: Boolean(certificationAccepted),
        draftStep: Number(draftStep) || 1,
        isDraft: true,
        status: 'draft',
        labAnalysis: labAnalysis || {},
        availabilityDate: availabilityDate ? new Date(availabilityDate) : new Date(Date.now() + 3 * 86400000),
        shippingTerms: {
          termType: shippingTerms || 'EXW',
          description: 'Standard pickup from vendor site.',
          availablePickupDate: availabilityDate ? new Date(availabilityDate) : new Date(Date.now() + 3 * 86400000),
        },
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Draft saved successfully.',
      data: draft,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Discard (delete) a draft listing
 * @route   DELETE /api/vendor-portal/listings/draft/:id
 * @access  Private (Vendor only)
 */
export const discardDraft = async (req, res, next) => {
  try {
    const vendor = await getVendorForUser(req);
    if (!vendor) {
      return res.status(404).json({ success: false, message: 'Vendor profile not found.' });
    }

    const { id } = req.params;
    let query = { vendor: vendor._id, isDraft: true };
    if (id && id !== 'current' && mongoose.isValidObjectId(id)) {
      query._id = id;
    }

    const deleted = await Lot.findOneAndDelete(query);
    if (!deleted) {
      return res.status(404).json({
        success: false,
        message: 'Draft not found or already discarded.',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Draft discarded successfully.',
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Validate and publish a new lot listing
 * @route   POST /api/vendor-portal/listings/publish
 * @access  Private (Vendor only)
 */
export const publishListing = async (req, res, next) => {
  try {
    const vendor = await getVendorForUser(req);
    if (!vendor) {
      return res.status(404).json({ success: false, message: 'Vendor profile not found.' });
    }

    const {
      draftId,
      materialType,
      purityGrade,
      quantityMT,
      packagingType,
      labAnalysis,
      pickupLocation,
      availabilityDate,
      shippingTerms,
      askingPricePerKg,
      certificationAccepted,
      title,
      description,
      region,
    } = req.body;

    const errors = {};

    // 1. Material Type Validation
    const cleanMaterial = (materialType || '').trim();
    if (!cleanMaterial) {
      errors.materialType = 'Material type is required.';
    }

    // 2. Purity Grade Validation (0 - 100)
    const numPurity = Number(purityGrade);
    if (purityGrade === undefined || purityGrade === null || purityGrade === '' || isNaN(numPurity) || numPurity < 0 || numPurity > 100) {
      errors.purityGrade = 'Purity grade must be a number between 0% and 100%.';
    }

    // 3. Quantity MT Validation (> 0)
    const numQty = Number(quantityMT);
    if (quantityMT === undefined || quantityMT === null || quantityMT === '' || isNaN(numQty) || numQty <= 0) {
      errors.quantityMT = 'Quantity must be a positive number greater than 0.';
    }

    // 4. Packaging Type Validation
    const cleanPackaging = (packagingType || '').trim();
    if (!cleanPackaging) {
      errors.packagingType = 'Packaging type is required.';
    }

    // 5. Pickup Location Validation
    const cleanLocation = (pickupLocation || '').trim();
    if (!cleanLocation) {
      errors.pickupLocation = 'Pickup location is required.';
    }

    // 5b. Region Validation (must be one of the regions stored in the database)
    const cleanRegion = typeof region === 'string' ? region.trim() : '';
    if (!cleanRegion) {
      errors.region = 'Region is required.';
    } else if (!(await ListingOption.findOne({ category: 'region', value: cleanRegion, isActive: true }))) {
      errors.region = 'Please select a valid region.';
    }

    // 6. Availability Date Validation (not in the past)
    if (!availabilityDate) {
      errors.availabilityDate = 'Availability date is required.';
    } else {
      const dateVal = new Date(availabilityDate);
      if (isNaN(dateVal.getTime())) {
        errors.availabilityDate = 'Please provide a valid availability date.';
      } else {
        const todayStart = new Date();
        todayStart.setHours(0, 0, 0, 0);
        if (dateVal < todayStart) {
          errors.availabilityDate = 'Availability date cannot be in the past.';
        }
      }
    }

    // 7. Shipping Terms Validation
    const cleanShipping = (shippingTerms || '').trim();
    if (!cleanShipping) {
      errors.shippingTerms = 'Shipping terms (incoterms) are required.';
    }

    // 8. Asking Price Validation (> 0)
    const numPrice = Number(askingPricePerKg);
    if (askingPricePerKg === undefined || askingPricePerKg === null || askingPricePerKg === '' || isNaN(numPrice) || numPrice <= 0) {
      errors.askingPricePerKg = 'Asking price per kg must be greater than ₹0.00.';
    }

    // 9. Safety & Purity Certification Acceptance
    if (!certificationAccepted) {
      errors.certificationAccepted = 'You must certify compliance with safety standards and reported purity accuracy.';
    }

    if (Object.keys(errors).length > 0) {
      return res.status(400).json({
        success: false,
        message: 'Validation failed. Please correct the highlighted errors.',
        errors,
      });
    }

    // Generate formal Lot ID
    const resolvedTitle = title?.trim() || `${numQty} MT ${cleanMaterial} (${numPurity}%)`;
    const resolvedDescription =
      description?.trim() ||
      `Industrial certified secondary lead batch. Material: ${cleanMaterial}, Purity: ${numPurity}%, Packaging: ${cleanPackaging}, Terms: ${cleanShipping}.`;

    let lot = null;

    if (draftId && mongoose.isValidObjectId(draftId)) {
      lot = await Lot.findOne({
        _id: draftId,
        vendor: vendor._id,
      });
    }

    const maxAttempts = 3;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const formalLotId = await generateUniqueLotId('LOT');
      try {
        if (lot) {
          // Transition draft to published
          lot.lotId = formalLotId;
          lot.title = resolvedTitle;
          lot.material = cleanMaterial;
          lot.materialType = cleanMaterial;
          lot.description = resolvedDescription;
          lot.leadPurity = numPurity;
          lot.purityGrade = numPurity;
          lot.quantity = numQty;
          lot.quantityMT = numQty;
          lot.pricePerKg = numPrice;
          lot.askingPricePerKg = numPrice;
          lot.packagingType = cleanPackaging;
          lot.location = cleanLocation;
          lot.pickupLocation = cleanLocation;
          lot.region = cleanRegion;
          lot.availabilityDate = new Date(availabilityDate);
          lot.shippingTerms = {
            termType: cleanShipping,
            description: `Pickup from vendor facility (${cleanLocation}). Terms: ${cleanShipping}.`,
            availablePickupDate: new Date(availabilityDate),
          };
          lot.certificationAccepted = true;
          lot.isDraft = false;
          lot.status = 'Available';

          if (labAnalysis && labAnalysis.fileUrl) {
            lot.labAnalysis = {
              fileUrl: labAnalysis.fileUrl,
              fileName: labAnalysis.fileName || 'Lab-Analysis.pdf',
              fileSize: Number(labAnalysis.fileSize) || 0,
              mimeType: labAnalysis.mimeType || 'application/pdf',
              uploadedAt: labAnalysis.uploadedAt || new Date(),
            };
          }

          await lot.save();
        } else {
          // Create new published lot
          lot = await Lot.create({
            lotId: formalLotId,
            title: resolvedTitle,
            material: cleanMaterial,
            materialType: cleanMaterial,
            description: resolvedDescription,
            vendor: vendor._id,
            leadPurity: numPurity,
            purityGrade: numPurity,
            quantity: numQty,
            quantityMT: numQty,
            pricePerKg: numPrice,
            askingPricePerKg: numPrice,
            packagingType: cleanPackaging,
            location: cleanLocation,
            pickupLocation: cleanLocation,
            region: cleanRegion,
            availabilityDate: new Date(availabilityDate),
            shippingTerms: {
              termType: cleanShipping,
              description: `Pickup from vendor facility (${cleanLocation}). Terms: ${cleanShipping}.`,
              availablePickupDate: new Date(availabilityDate),
            },
            certificationAccepted: true,
            isDraft: false,
            status: 'Available',
            labAnalysis: labAnalysis || {},
          });
        }
        break;
      } catch (saveErr) {
        if (isDuplicateLotIdError(saveErr) && attempt < maxAttempts - 1) {
          continue;
        }
        throw saveErr;
      }
    }

    return res.status(201).json({
      success: true,
      message: `Batch listing ${lot.lotId} published successfully to the Marketplace!`,
      data: lot,
    });
  } catch (error) {
    next(error);
  }
};
