// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { editedTemplate } from '../../server/tests/helpers/pptxTemplateFixtures.js';

/** The invented company of the slide journeys: a document template with a logo and a dark title. */

const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 48"><rect width="48" height="48" rx="10" fill="#E30613"/><path d="M12 36 24 12l12 24z" fill="#fff"/><text x="58" y="33" font-family="Arial" font-size="24" font-weight="700" fill="#1E2A4A">ACME</text></svg>`;

/**
 * iHub's built-in slide template made into a company one: a logo and a dark band
 * on every slide, and a title slide on dark blue.
 */
function companyTemplate() {
  return editedTemplate(async zip => {
    const masterPath = 'ppt/slideMasters/slideMaster1.xml';
    const master = await zip.file(masterPath).async('string');
    const band = `<p:sp><p:nvSpPr><p:cNvPr id="90" name="Band"/><p:cNvSpPr/><p:nvPr userDrawn="1"/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="6720840"/><a:ext cx="12192000" cy="137160"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="1E2A4A"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr></p:sp>`;
    const logo = `<p:pic><p:nvPicPr><p:cNvPr id="91" name="Logo"/><p:cNvPicPr/><p:nvPr userDrawn="1"/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdLogo"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="10287000" y="228600"/><a:ext cx="1463040" cy="438912"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
    zip.file(masterPath, master.replace('</p:spTree>', `${band}${logo}</p:spTree>`));
    const relsPath = 'ppt/slideMasters/_rels/slideMaster1.xml.rels';
    const rels = await zip.file(relsPath).async('string');
    zip.file(
      relsPath,
      rels.replace(
        '</Relationships>',
        '<Relationship Id="rIdLogo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/acme-logo.svg"/></Relationships>'
      )
    );
    zip.file('ppt/media/acme-logo.svg', LOGO);
    const types = await zip.file('[Content_Types].xml').async('string');
    if (!types.includes('Extension="svg"')) {
      zip.file(
        '[Content_Types].xml',
        types.replace(
          '<Default ',
          '<Default Extension="svg" ContentType="image/svg+xml"/><Default '
        )
      );
    }
    // The title slide: dark blue, with white text.
    const titlePath = 'ppt/slideLayouts/slideLayout1.xml';
    const title = (await zip.file(titlePath).async('string'))
      .replace(
        '<p:cSld name="Title Slide">',
        '<p:cSld name="Title Slide"><p:bg><p:bgPr><a:solidFill><a:srgbClr val="1E2A4A"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>'
      )
      .replace(
        '<a:defRPr sz="4400"></a:defRPr>',
        '<a:defRPr sz="4400"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:defRPr>'
      )
      .replace(
        '<a:schemeClr val="tx1"><a:lumMod val="65000"/><a:lumOff val="35000"/></a:schemeClr>',
        '<a:srgbClr val="C9D3E8"/>'
      );
    zip.file(titlePath, title);
  });
}

/**
 * Create the document template `id` with the company's slide template (replacing one a broken
 * run left).
 *
 * @param {import('@playwright/test').APIRequestContext} request - Of a signed-in admin.
 * @param {string} id
 */
export async function putCompanyTemplate(request, id) {
  await request.delete(`/api/admin/document-templates/${id}`);
  const created = await request.post('/api/admin/document-templates', {
    data: {
      id,
      name: { en: 'ACME', de: 'ACME' },
      brand: { companyName: 'ACME GmbH', primaryColor: '#E30613' }
    }
  });
  if (!created.ok()) throw new Error(`Creating the template failed: HTTP ${created.status()}`);
  const uploaded = await request.post(
    `/api/admin/document-templates/${id}/files/powerpointTemplate`,
    {
      multipart: {
        file: {
          name: 'ACME.pptx',
          mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          buffer: await companyTemplate()
        }
      }
    }
  );
  if (!uploaded.ok()) throw new Error(`Uploading the template failed: HTTP ${uploaded.status()}`);
}
